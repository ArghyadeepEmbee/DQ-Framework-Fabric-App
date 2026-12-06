import json, re, struct, pyodbc
from datetime import datetime
from pyspark.sql import functions as F
from delta.tables import DeltaTable

# Config database written by the DQ app (sqldb_dq_config). Pending rows have applied = 0.
SERVER = "ckmyu4mnjwou3l42vpr5zjbmwi-pxwem3jdh6uudlfcpdx6rmjmze.database.fabric.microsoft.com"
DB = "sqldb_dq_config-bac33bd4-4efc-4f56-9a72-af81e15fe4c8"
URL = f"jdbc:sqlserver://{SERVER}:1433;databaseName={DB};encrypt=true;trustServerCertificate=false"
tok = notebookutils.credentials.getToken("https://database.windows.net/")

SEVERITY_WEIGHT = {"Critical": 3, "Warning": 2, "Info": 1}
LAYERS = (None, "", "Bronze", "Silver", "Gold", "Reference")
STATUSES = ("New", "In review", "Fixed", "Accepted")
NOW = datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")

def read_pending(table):
    df = (spark.read.format("jdbc").option("url", URL).option("dbtable", f"(select * from dbo.{table} where applied = 0) q")
          .option("accessToken", tok).option("driver", "com.microsoft.sqlserver.jdbc.SQLServerDriver").load())
    return [r.asDict() for r in df.orderBy("edit_id").collect()]

# --- ensure the log table exists
spark.sql("""create table if not exists dq_config_log (log_ts timestamp, source string, edit_id int, item_key string,
             outcome string, message string) using delta""")

catalogue = {r.check_type: r.dimension for r in spark.table("dq_check_catalogue").collect()}
dataset_ids = {r.dataset_id for r in spark.table("dq_dataset").collect()}
for _c in ("workspace_id", "lakehouse_id", "workspace_name"):          # v2: a dataset can live in another workspace; workspace_name is for humans
    if _c not in spark.table("dq_dataset").columns: spark.sql(f"ALTER TABLE dq_dataset ADD COLUMNS ({_c} string)")
existing_ds = {r.dataset_id: r.asDict() for r in spark.table("dq_dataset").collect()}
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

def delete_dataset(dataset_id, delete_history):
    """Remove registry/rules and, when requested, all dependent history for one dataset."""
    for table in ("dq_rule", "dq_dataset"):
        try: DeltaTable.forName(spark, table).delete(F.col("dataset_id") == dataset_id)
        except Exception: pass
    if delete_history:
        for table in ("dq_run", "dq_result", "dq_quarantine", "dq_profile", "dq_score_daily", "dq_dimension_daily", "dq_rule_coverage"):
            try: DeltaTable.forName(spark, table).delete(F.col("dataset_id") == dataset_id)
            except Exception: pass

# ------------------------------------------------------------------ datasets
valid = []
for e in read_pending("dataset_edit"):
    action = (e.get("action") or "").strip().lower()
    if not action and (e.get("domain") or "").startswith("__dq_action__:"):
        _, action, flag = (e.get("domain") or "").split(":", 2)
        e["delete_history"] = flag == "1"
    action = action or "upsert"
    if action in ("retire", "delete"):
        did = (e.get("dataset_id") or "").strip()
        if not did: note("dataset_edit", e, "?", "Refused", "dataset_id is required"); continue
        if action == "retire":
            e["domain"] = None
            valid.append(e)
            e["is_active"] = False
            continue
        delete_dataset(did, bool(e.get("delete_history")))
        note("dataset_edit", e, did, "Applied", "dataset and rules deleted" + (" with history" if e.get("delete_history") else "; history retained"))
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
            table_df = (spark.read.format("delta").load(ref) if wsid and lhid else spark.table(ref)).limit(0)
            table_df.count()
            columns = set(table_df.columns)
            pks = [x.strip() for x in (e.get("primary_key") or "").split(",") if x.strip()]
            pii = [x.strip() for x in (e.get("pii_columns") or "").split(",") if x.strip()]
            missing_pk = [x for x in pks if x not in columns]
            missing_pii = [x for x in pii if x not in columns]
            if missing_pk: errs.append(f"primary_key column(s) not found: {', '.join(missing_pk)}")
            if missing_pii: errs.append(f"pii_columns column(s) not found: {', '.join(missing_pii)}")
            if not pks and e.get("is_active"): errs.append("an active dataset requires at least one primary_key column")
        except Exception:
            errs.append(f"table '{t}' not found in lakehouse {lh}" + (f" (workspace {wsid})" if wsid else ""))
    if errs: note("dataset_edit", e, e.get("dataset_id") or "?", "Refused", "; ".join(errs))
    else: valid.append(e)
rows = []
for e in last_valid(valid, "dataset_edit", "dataset_id"):
    rows.append({"dataset_id": e["dataset_id"].strip(), "lakehouse": e.get("lakehouse") or "lh_dq", "schema_name": e.get("schema_name") or "dbo",
                 "table_name": e["table_name"].strip(), "layer": e.get("layer"), "domain": e.get("domain"), "primary_key": e.get("primary_key"),
                 "owner_email": e.get("owner_email"), "sla_hours": e.get("sla_hours"), "load_date_column": e.get("load_date_column"),
                 "pii_columns": e.get("pii_columns"), "is_active": bool(e.get("is_active")), "workspace_id": ids_for(e)[0] or None, "lakehouse_id": ids_for(e)[1] or None,
                 "workspace_name": ws_name(ids_for(e)[0]) or (existing_ds.get(e["dataset_id"].strip()) or {}).get("workspace_name")})
    note("dataset_edit", e, e["dataset_id"], "Applied", "")
    dataset_ids.add(e["dataset_id"].strip())
if rows: upsert("dq_dataset", "dataset_id", rows)

# ------------------------------------------------------------------ rules
valid = []
for e in read_pending("rule_edit"):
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
quarantine = DeltaTable.forName(spark, "dq_quarantine")
for e in read_pending("remediation_edit"):
    key = f"{e.get('dataset_id')}/{e.get('rule_id')}/{e.get('record_key')}"
    if e.get("status") not in STATUSES:
        note("remediation_edit", e, key, "Refused", f"status '{e.get('status')}' must be one of {', '.join(STATUSES)}"); continue
    cond = (F.col("dataset_id") == e["dataset_id"]) & (F.col("rule_id") == e["rule_id"]) & (F.col("record_key") == e["record_key"])
    if spark.table("dq_quarantine").where(cond).count() == 0:
        note("remediation_edit", e, key, "Refused", "no quarantine row matches dataset, rule and record key"); continue
    quarantine.update(cond, {"remediation_status": F.lit(e["status"])})
    note("remediation_edit", e, key, "Applied", "")

# ------------------------------------------------------------------ write log, mark rows processed in the config database
if log:
    spark.createDataFrame(log, schema="log_ts string, source string, edit_id int, item_key string, outcome string, message string") \
         .withColumn("log_ts", F.col("log_ts").cast("timestamp")).write.mode("append").insertInto("dq_config_log")
raw = tok.encode("utf-16-le")
conn = pyodbc.connect(f"Driver={{ODBC Driver 18 for SQL Server}};Server=tcp:{SERVER},1433;Database={DB};Encrypt=yes;TrustServerCertificate=no",
                      attrs_before={1256: struct.pack(f"<I{len(raw)}s", len(raw), raw)})
cur = conn.cursor()
for table, ids in processed.items():
    for i in ids: cur.execute(f"UPDATE dbo.{table} SET applied = 1 WHERE edit_id = ?", i)
conn.commit(); conn.close()

summary = {"applied": sum(1 for l in log if l[4] == "Applied"), "refused": sum(1 for l in log if l[4] == "Refused"),
           "superseded": sum(1 for l in log if l[4] == "Superseded")}
print(summary)
for l in log:
    if l[4] == "Refused": print("REFUSED", l[1], l[2], l[3], "->", l[5])
notebookutils.notebook.exit(json.dumps(summary))
