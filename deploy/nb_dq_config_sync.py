import json, re, struct, pyodbc
from datetime import datetime
from pyspark.sql import functions as F
from delta.tables import DeltaTable

# Config database written by the DQ app (sqldb_dq_config). Pending rows have applied = 0.
SERVER = "__SQL_SERVER__"
DB = "__SQL_DB__"
tok = notebookutils.credentials.getToken("https://database.windows.net/")
_raw = tok.encode("utf-16-le")
conn = pyodbc.connect(f"Driver={{ODBC Driver 18 for SQL Server}};Server=tcp:{SERVER},1433;Database={DB};Encrypt=yes;TrustServerCertificate=no",
                      attrs_before={1256: struct.pack(f"<I{len(_raw)}s", len(_raw), _raw)})

SEVERITY_WEIGHT = {"Critical": 3, "Warning": 2, "Info": 1}
LAYERS = (None, "", "Bronze", "Silver", "Gold", "Reference")
STATUSES = ("New", "In review", "Fixed", "Accepted")
NOW = datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")

def read_pending(table):
    """Pending edits straight through ODBC (no Spark job). Decimals become floats, datetimes text."""
    cur = conn.cursor()
    cur.execute(f"select * from dbo.{table} where applied = 0 order by edit_id")
    cols = [c[0] for c in cur.description]
    out = []
    for row in cur.fetchall():
        d = dict(zip(cols, row))
        for k, v in d.items():
            if hasattr(v, "is_finite"): d[k] = float(v)                 # Decimal
            elif isinstance(v, datetime): d[k] = v.strftime("%Y-%m-%d %H:%M:%S")
        out.append(d)
    return out

pending = {t: read_pending(t) for t in ("dataset_edit", "rule_edit", "remediation_edit")}

# --- the registry, read once. onboarded_at = when the dataset was first registered (the app lists the newest first)
for _c, _t in (("workspace_id", "string"), ("lakehouse_id", "string"), ("workspace_name", "string"), ("onboarded_at", "timestamp")):
    if _c not in spark.table("dq_dataset").columns: spark.sql(f"ALTER TABLE dq_dataset ADD COLUMNS ({_c} {_t})")
existing_ds = {r.dataset_id: r.asDict() for r in spark.table("dq_dataset").collect()}
dataset_ids = set(existing_ds)

# datasets registered before onboarded_at existed: the time of their first edit in the config database, else of their first run
_missing = [i for i, r in existing_ds.items() if r.get("onboarded_at") is None]
if _missing:
    _cur = conn.cursor()
    # first edit AFTER the dataset's latest delete, so a dataset deleted and onboarded again shows its new onboarding time
    _cur.execute("""select e.dataset_id, min(e.modified_at) from dbo.dataset_edit e
                    where (e.domain is null or e.domain not like '__dq_action__:delete%')
                      and e.edit_id > coalesce((select max(d.edit_id) from dbo.dataset_edit d
                                                where d.dataset_id = e.dataset_id and d.domain like '__dq_action__:delete%'), 0)
                    group by e.dataset_id""")
    _first_edit = {r[0]: r[1] for r in _cur.fetchall() if r[1] is not None}
    _first_run = {r[0]: r[1] for r in spark.table("dq_run").groupBy("dataset_id").agg(F.min("start_ts")).collect()}
    _fill = [(i, _first_edit.get(i) or _first_run.get(i)) for i in _missing]
    _fill = [(i, t) for i, t in _fill if t is not None]
    if _fill:
        _src = spark.createDataFrame(_fill, "dataset_id string, onboarded_at timestamp")
        DeltaTable.forName(spark, "dq_dataset").alias("t").merge(_src.alias("s"), "t.dataset_id = s.dataset_id") \
            .whenMatchedUpdate(set={"onboarded_at": "s.onboarded_at"}).execute()
        for i, t in _fill: existing_ds[i]["onboarded_at"] = t
    print(f"onboarded_at filled for {len(_fill)} of {len(_missing)} datasets")

if not any(pending.values()):                                     # nothing to do: stop before any further Spark work
    conn.close()
    print("no pending edits")
    notebookutils.notebook.exit(json.dumps({"applied": 0, "refused": 0, "superseded": 0}))

# --- ensure the log table exists
spark.sql("""create table if not exists dq_config_log (log_ts timestamp, source string, edit_id int, item_key string,
             outcome string, message string) using delta""")
catalogue = {r.check_type: r.dimension for r in spark.table("dq_check_catalogue").collect()}
def ids_for(e):
    """workspace_id / lakehouse_id of an edit; an edit that omits them keeps the dataset's current location."""
    old = existing_ds.get(e.get("dataset_id")) or {}
    return ((e.get("workspace_id") or old.get("workspace_id") or "").strip(), (e.get("lakehouse_id") or old.get("lakehouse_id") or "").strip())
_wsn = {}
def ws_name(wsid):
    """Friendly workspace name for dq_dataset.workspace_name (the old row's value is kept if the lookup fails)."""
    if not wsid: return None
    if wsid not in _wsn:
        try:
            import sempy.fabric as _fab
            _wsn[wsid] = _fab.resolve_workspace_name(wsid)
        except Exception:
            _wsn[wsid] = None
    return _wsn[wsid]
_rules0 = spark.table("dq_rule").collect()
rule_version = {r.rule_id: (r.version or 0) for r in _rules0}
rule_dataset = {r.rule_id: r.dataset_id for r in _rules0}

def next_rule_id(dataset_id):
    """A new rule arrives from the app as NEW-<temp>. It gets the next free number of its dataset's prefix (R-BRZ-007),
    counted from dq_rule plus ids handed out earlier in this run, so two new rules can never share an id."""
    own = sorted(rid for rid, ds in rule_dataset.items() if ds == dataset_id)
    prefix = re.sub(r"-\d+$", "", own[0]) if own else "R-USR"
    nums = [int(x.rsplit("-", 1)[1]) for x in rule_dataset if x.startswith(prefix + "-") and x.rsplit("-", 1)[1].isdigit()]
    new_id = f"{prefix}-{(max(nums) if nums else 0) + 1:03d}"
    rule_dataset[new_id] = dataset_id
    return new_id

log, processed = [], {"dataset_edit": [], "rule_edit": [], "remediation_edit": []}
GONE = set()                                   # (source, edit_id) removed with a deleted dataset: no log line for them
def note(source, e, key, outcome, msg=""):
    log.append((NOW, source, int(e["edit_id"]), key, outcome, msg)); processed[source].append(int(e["edit_id"]))

def upsert(table, key, rows):
    """Merge full-row dicts into a Delta table, casting every value to the target column type."""
    target = spark.table(table)
    names = [f.name for f in target.schema]
    data = [tuple(None if r.get(c) is None else str(r.get(c)) for c in names) for r in rows]
    src = spark.createDataFrame(data, schema=", ".join(f"{c} string" for c in names))
    src = src.select(*[F.col(f.name).cast(f.dataType) for f in target.schema])
    (DeltaTable.forName(spark, table).alias("t").merge(src.alias("s"), f"t.{key} = s.{key}")
        .whenMatchedUpdate(set={c: f"s.{c}" for c in names if c != key}).whenNotMatchedInsertAll().execute())

def last_valid(valid, source, keyname):
    """Several pending edits for one key: only the newest valid one is applied, earlier ones are logged as superseded."""
    newest = {}
    for e in valid: newest[e[keyname]] = e
    for e in valid:
        if newest[e[keyname]] is not e: note(source, e, e[keyname], "Superseded", "a newer edit for the same item exists")
    return list(newest.values())

DELETE_MARK = "__dq_action__:delete"     # the app asks for a permanent delete by sending this in dataset_edit.domain
HISTORY_TABLES = ("dq_run", "dq_result", "dq_quarantine", "dq_profile", "dq_score_daily", "dq_dimension_daily", "dq_rule_coverage")

def _sql_list(vals): return ",".join("'" + str(v).replace("'", "''") + "'" for v in vals)

def delete_datasets(ids, keep):
    """Permanent delete of datasets: the registration, the rules and the whole history (runs, results, quarantine, profile,
    reporting rows), plus the sweep of rows of ANY dataset that is not registered (an interrupted earlier delete).
    ONE DELETE statement per table, all tables at the same time (each is its own Delta table, so they do not conflict).
    Profiles of unregistered datasets younger than a day are kept: the app offers them again when that onboarding resumes.
    The monitored tables themselves are never touched. Returns {table: rows removed}."""
    from concurrent.futures import ThreadPoolExecutor
    gone = f"dataset_id IN ({_sql_list(ids)})"
    stray = f"dataset_id NOT IN ({_sql_list(keep)})" if keep else "true"
    conds = {"dq_dataset": gone}
    for t in ("dq_rule",) + HISTORY_TABLES:
        conds[t] = f"({gone}) OR ({stray} AND profiled_at < current_timestamp() - INTERVAL 1 DAY)" if t == "dq_profile" else f"({gone}) OR ({stray})"
    def one(item):
        table, cond = item
        try:
            r = spark.sql(f"DELETE FROM {table} WHERE {cond}").collect()   # Delta returns num_affected_rows
            return table, int(r[0][0]) if r and r[0][0] is not None else 0
        except Exception as ex:
            print(f"{table}: not deleted ({str(ex)[:160]})")             # a reporting table that does not exist yet
            return table, 0
    with ThreadPoolExecutor(max_workers=len(conds)) as pool:
        return dict(pool.map(one, conds.items()))

def split_cols(s): return [x.strip() for x in (s or "").split(",") if x.strip()]

# ------------------------------------------------------------------ datasets
valid, deletes = [], {}                   # deletes: dataset_id -> the delete edits asking for it
for e in pending["dataset_edit"]:
    did = (e.get("dataset_id") or "").strip()
    if (e.get("domain") or "").startswith(DELETE_MARK):
        if not did: note("dataset_edit", e, "?", "Refused", "dataset_id is required"); continue
        for v in [v for v in valid if (v.get("dataset_id") or "").strip() == did]:      # earlier edits of this batch are void
            valid.remove(v); note("dataset_edit", v, did, "Superseded", "the dataset was deleted")
        deletes.setdefault(did, []).append(e)
        dataset_ids.discard(did); existing_ds.pop(did, None)
        for rid in [r for r, ds in rule_dataset.items() if ds == did]: rule_dataset.pop(rid); rule_version.pop(rid, None)
        continue
    errs = []
    for f in ("dataset_id", "table_name"):
        if not (e.get(f) or "").strip(): errs.append(f"{f} is required")
    if e.get("layer") not in LAYERS: errs.append(f"layer '{e.get('layer')}' must be Bronze, Silver, Gold or Reference")
    if e.get("sla_hours") is not None and e["sla_hours"] <= 0: errs.append("sla_hours must be greater than 0")
    t = (e.get("table_name") or "").strip()
    lh = (e.get("lakehouse") or "lh_dq").strip(); sc = (e.get("schema_name") or "dbo").strip()
    wsid, lhid = ids_for(e)
    if wsid and lhid: ref = f"abfss://{wsid}@onelake.dfs.fabric.microsoft.com/{lhid}/Tables/{sc}/{t}"
    else: ref = (t if sc.lower() == "dbo" else f"{sc}.{t}") if lh.lower() == "lh_dq" else f"{lh}.{sc}.{t}"
    if t:
        try:
            cols = set((spark.read.format("delta").load(ref) if wsid and lhid else spark.table(ref)).limit(0).columns)
            for label, names in (("primary key", split_cols(e.get("primary_key"))), ("PII", split_cols(e.get("pii_columns"))),
                                 ("load date", split_cols(e.get("load_date_column")))):
                missing = [c for c in names if c not in cols]
                if missing: errs.append(f"{label} column(s) not in the table: {', '.join(missing)}")
            if e.get("is_active") and not split_cols(e.get("primary_key")): errs.append("an active dataset needs a primary key column")
        except Exception:
            errs.append(f"table '{t}' not found in lakehouse {lh}" + (f" (workspace {wsid})" if wsid else ""))
    if errs: note("dataset_edit", e, e.get("dataset_id") or "?", "Refused", "; ".join(errs))
    else: valid.append(e)
# all deletes of this batch at once (before the upserts, so a dataset deleted and then onboarded again in one batch comes back)
if deletes:
    keep = list(dataset_ids | {(v.get("dataset_id") or "").strip() for v in valid})
    _t = datetime.utcnow()
    removed = delete_datasets(list(deletes), keep)
    print(f"deleted in {(datetime.utcnow() - _t).total_seconds():.1f}s:", removed)
    what = ", ".join(f"{k} {v}" for k, v in removed.items() if v)
    for did, edits in deletes.items():
        for k, e in enumerate(edits):
            note("dataset_edit", e, did, "Applied", ("deleted with history: " + what if what else "already deleted, nothing left to remove") if k == 0 else "same delete asked again")
    # the config database and dq_config_log follow the same rule: edits (and their log lines) of datasets that are not
    # registered go, including the delete request itself; a dataset onboarded again starts with a clean edit history
    _c = conn.cursor()
    _not_in = f"dataset_id not in ({','.join('?' * len(keep))})" if keep else "1 = 1"
    gone = {t: [r[0] for r in _c.execute(f"select edit_id from dbo.{t} where {_not_in}", *keep).fetchall()]
            for t in ("dataset_edit", "rule_edit", "remediation_edit")}
    for t, ids_ in gone.items():
        if ids_: _c.execute(f"delete from dbo.{t} where {_not_in}", *keep)
    # assignments of quarantine records of deleted datasets go too (dbo.audit_log is never swept: it is the audit trail)
    if _c.execute("select object_id('dbo.quarantine_assignment')").fetchone()[0]:
        _c.execute(f"delete from dbo.quarantine_assignment where {_not_in}", *keep)
    conn.commit()
    _gone_cond = F.lit(False)
    for t, ids_ in gone.items():
        if ids_: _gone_cond = _gone_cond | ((F.col("source") == t) & F.col("edit_id").isin(ids_))
    if any(gone.values()):
        DeltaTable.forName(spark, "dq_config_log").delete(_gone_cond)
        print("removed edits of unregistered datasets:", {t: len(v) for t, v in gone.items()})
    GONE = {(t, i) for t, v in gone.items() for i in v}      # their log lines of THIS run are not written either
rows = []
for e in last_valid(valid, "dataset_edit", "dataset_id"):
    rows.append({"dataset_id": e["dataset_id"].strip(), "lakehouse": e.get("lakehouse") or "lh_dq", "schema_name": e.get("schema_name") or "dbo",
                 "table_name": e["table_name"].strip(), "layer": e.get("layer"), "domain": e.get("domain"), "primary_key": e.get("primary_key"),
                 "owner_email": e.get("owner_email"), "sla_hours": e.get("sla_hours"), "load_date_column": e.get("load_date_column"),
                 "pii_columns": e.get("pii_columns"), "is_active": bool(e.get("is_active")), "workspace_id": ids_for(e)[0] or None, "lakehouse_id": ids_for(e)[1] or None,
                 "workspace_name": ws_name(ids_for(e)[0]) or (existing_ds.get(e["dataset_id"].strip()) or {}).get("workspace_name"),
                 # the first registration keeps its time; a new (or deleted and onboarded again) dataset gets now
                 "onboarded_at": (existing_ds.get(e["dataset_id"].strip()) or {}).get("onboarded_at") or NOW})
    note("dataset_edit", e, e["dataset_id"], "Applied", "")
    dataset_ids.add(e["dataset_id"].strip())
if rows: upsert("dq_dataset", "dataset_id", rows)

# ------------------------------------------------------------------ rules
valid = []
for e in pending["rule_edit"]:
    errs = []
    if not (e.get("rule_id") or "").strip(): errs.append("rule_id is required")
    if e.get("dataset_id") not in dataset_ids: errs.append(f"unknown dataset_id '{e.get('dataset_id')}'")
    if e.get("check_type") not in catalogue: errs.append(f"unknown check_type '{e.get('check_type')}'")
    if e.get("severity") not in SEVERITY_WEIGHT: errs.append(f"severity '{e.get('severity')}' must be Critical, Warning or Info")
    thr = e.get("threshold_pct")
    if thr is None or not (0 <= float(thr) <= 100): errs.append(f"threshold_pct '{thr}' must be between 0 and 100")
    if e.get("params_json"):
        try:
            if not isinstance(json.loads(e["params_json"]), dict): errs.append("params_json must be a JSON object")
        except Exception: errs.append("params_json is not valid JSON")
    if errs: note("rule_edit", e, e.get("rule_id") or "?", "Refused", "; ".join(errs))
    else:
        if e["rule_id"].strip().upper().startswith("NEW-"): e["rule_id"] = next_rule_id(e["dataset_id"])   # id is only spent on a valid rule
        valid.append(e)
rows = []
for e in last_valid(valid, "rule_edit", "rule_id"):
    rid = e["rule_id"].strip()
    rows.append({"rule_id": rid, "dataset_id": e["dataset_id"], "column_name": e.get("column_name"),
                 "dimension": e.get("dimension") or catalogue[e["check_type"]], "check_type": e["check_type"],
                 "params_json": e.get("params_json") or "{}", "threshold_pct": e["threshold_pct"], "severity": e["severity"],
                 "weight": e.get("weight") or SEVERITY_WEIGHT[e["severity"]], "is_active": bool(e.get("is_active")),
                 "description": e.get("description"), "version": rule_version.get(rid, 0) + 1,
                 "modified_by": e.get("modified_by") or "dq_app", "modified_at": e.get("modified_at") or NOW})
    note("rule_edit", e, rid, "Applied", "")
if rows: upsert("dq_rule", "rule_id", rows)

# ------------------------------------------------------------------ quarantine status
# all status changes in ONE existence check and ONE merge (was a count + an update per record)
rkey = lambda e: f"{e.get('dataset_id')}/{e.get('rule_id')}/{e.get('record_key')}"
valid = []
for e in pending["remediation_edit"]:
    if e.get("status") not in STATUSES:
        note("remediation_edit", e, rkey(e), "Refused", f"status '{e.get('status')}' must be one of {', '.join(STATUSES)}")
    else:
        e["rkey"] = rkey(e); valid.append(e)
latest = last_valid(valid, "remediation_edit", "rkey")              # several clicks on one record: the newest wins
if latest:
    src = spark.createDataFrame([(e["dataset_id"], e["rule_id"], e["record_key"], e["status"]) for e in latest],
                                "dataset_id string, rule_id string, record_key string, status string")
    found = {f"{r.dataset_id}/{r.rule_id}/{r.record_key}" for r in
             spark.table("dq_quarantine").select("dataset_id", "rule_id", "record_key").join(src.select("dataset_id", "rule_id", "record_key"),
                                                                                       ["dataset_id", "rule_id", "record_key"]).distinct().collect()}
    (DeltaTable.forName(spark, "dq_quarantine").alias("t")
        .merge(src.alias("s"), "t.dataset_id = s.dataset_id AND t.rule_id = s.rule_id AND t.record_key = s.record_key")
        .whenMatchedUpdate(set={"remediation_status": "s.status"}).execute())
    for e in latest:
        if e["rkey"] in found: note("remediation_edit", e, e["rkey"], "Applied", "")
        else: note("remediation_edit", e, e["rkey"], "Refused", "no quarantine row matches dataset, rule and record key")

# ------------------------------------------------------------------ write log, mark rows processed in the config database
log_rows = [l for l in log if (l[1], l[2]) not in GONE]
if log_rows:
    spark.createDataFrame(log_rows, schema="log_ts string, source string, edit_id int, item_key string, outcome string, message string") \
         .withColumn("log_ts", F.col("log_ts").cast("timestamp")).write.mode("append").insertInto("dq_config_log")
cur = conn.cursor()
for table, ids in processed.items():
    if ids: cur.executemany(f"UPDATE dbo.{table} SET applied = 1 WHERE edit_id = ?", [(i,) for i in ids])
conn.commit(); conn.close()

summary = {"applied": sum(1 for l in log if l[4] == "Applied"), "refused": sum(1 for l in log if l[4] == "Refused"),
           "superseded": sum(1 for l in log if l[4] == "Superseded")}
print(summary)
for l in log:
    if l[4] == "Refused": print("REFUSED", l[1], l[2], l[3], "->", l[5])
notebookutils.notebook.exit(json.dumps(summary))
