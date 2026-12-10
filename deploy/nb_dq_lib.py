# =====================================================================
# nb_dq_lib  -  reusable, metadata-driven DQ engine library
# Design: configuration over code. Rules live in dq_rule; this library
# only maps check_type -> function. New check type = 1 function + 1 registry entry.
# Run from other notebooks with:  %run nb_dq_lib
# Requires the default Lakehouse (lh_dq) attached to the calling notebook.
# =====================================================================
import json, re, uuid, datetime as dt
from functools import reduce
from pyspark.sql import DataFrame, functions as F
from pyspark.sql.window import Window

try: FILES_DIR
except NameError: FILES_DIR = "Files/dq_data"          # where the CSV folder was uploaded
try: TABLE_FORMAT
except NameError: TABLE_FORMAT = "delta"               # Fabric default
MAX_QUARANTINE_PER_RULE = 5000                         # cap rows captured per rule per run
WEIGHT = {"Critical": 3, "Warning": 2, "Info": 1}

SCHEMAS = {
 "dq_dataset": "dataset_id string, lakehouse string, schema_name string, table_name string, layer string, domain string, "
               "primary_key string, owner_email string, sla_hours int, load_date_column string, pii_columns string, is_active boolean",
 "dq_rule": "rule_id string, dataset_id string, column_name string, dimension string, check_type string, params_json string, "
            "threshold_pct decimal(5,2), severity string, weight int, is_active boolean, description string, version int, "
            "modified_by string, modified_at timestamp",
 "dq_run": "run_id string, pipeline_run_id string, dataset_id string, load_filter string, run_date date, start_ts timestamp, "
           "end_ts timestamp, status string, dq_score double, rating string, rules_total int, rules_failed int, critical_failed_rules string",
 "dq_result": "run_id string, rule_id string, dataset_id string, dimension string, check_type string, column_name string, "
              "severity string, weight int, records_checked bigint, records_failed bigint, pass_pct double, metric_value double, "
              "threshold_pct double, status string, sample_failed_keys string, error_message string, run_date date, run_ts timestamp",
 "dq_quarantine": "run_id string, rule_id string, dataset_id string, record_key string, record_json string, failure_reason string, "
                  "remediation_status string, quarantined_at timestamp, run_date date",
 "dq_check_catalogue": "dimension string, check_type string, level string, description string, params_example string, "
                       "default_threshold string, default_severity string",
 "dq_profile": "dataset_id string, column_name string, data_type string, row_count bigint, null_count bigint, null_pct double, "
               "distinct_count bigint, min_value string, max_value string, top_values string, top_patterns string, profiled_at timestamp",
}
PARTITION = {"dq_result": ["run_date"], "dq_quarantine": ["run_date"]}
SOURCE_SCHEMAS = {
 "bronze_sales_orders": "order_id string, customer_id string, order_date date, ship_date date, amount decimal(12,2), quantity int, discount_pct int, status string, country_code string, payment_mode string, load_date date, load_ts timestamp",
 "silver_sales_orders": "order_id string, customer_id string, order_date date, ship_date date, amount decimal(12,2), quantity int, discount_pct int, status string, country_code string, payment_mode string, load_date date, load_ts timestamp",
 "fact_sales": "sales_key bigint, order_id string, customer_key string, order_date date, gross_amount decimal(12,2), net_amount decimal(12,2), quantity int, country_code string, load_date date, load_ts timestamp",
 "dim_customer": "customer_id string, customer_name string, email string, phone string, pan string, gstin string, pin_code string, state string, country_code string, segment string, created_date date, is_active boolean, load_ts timestamp",
 "ref_country": "country_code string, country_name string, region string, load_ts timestamp",
}

# ---------------------------------------------------------------- helpers
def save_table(df, name, mode="append"):
    w = df.write.format(TABLE_FORMAT).mode(mode)
    if mode == "overwrite" and TABLE_FORMAT == "delta": w = w.option("overwriteSchema", "true")
    parts = PARTITION.get(name)
    if parts: w = w.partitionBy(*parts)
    w.saveAsTable(name)

def empty_df(name): return spark.createDataFrame([], SCHEMAS[name])

def ensure_dq_tables():
    existing = {t.name for t in spark.catalog.listTables()}
    for t in SCHEMAS:
        if t not in existing:
            save_table(empty_df(t), t, "overwrite")
    print("DQ tables ready:", ", ".join(SCHEMAS))

def read_csv(path, ddl):
    return (spark.read.option("header", True).option("quote", '"').option("escape", '"')
            .option("mode", "FAILFAST").schema(ddl).csv(path))

def load_config():
    """Load config CSVs into dq_dataset / dq_rule / dq_check_catalogue (overwrite). Later the DQ app writes the same tables."""
    for t, f in [("dq_dataset", "dq_dataset.csv"), ("dq_rule", "dq_rule.csv"), ("dq_check_catalogue", "dq_check_catalogue.csv")]:
        df = read_csv(f"{FILES_DIR}/config/{f}", SCHEMAS[t]); save_table(df, t, "overwrite")
        print(f"{t}: {spark.table(t).count()} rows")

def load_source_tables():
    for t, ddl in SOURCE_SCHEMAS.items():
        df = read_csv(f"{FILES_DIR}/source/{t}.csv", ddl); save_table(df, t, "overwrite")
        print(f"{t}: {spark.table(t).count()} rows")

def get_dataset(dataset_id):
    r = spark.table("dq_dataset").filter(F.col("dataset_id") == dataset_id).collect()
    if not r: raise ValueError(f"dataset_id not found in dq_dataset: {dataset_id}")
    return r[0].asDict()

def table_ref(ds):
    """Spark table name for a dataset (default Lakehouse). For a schema-enabled Lakehouse set schema_name to something other than dbo."""
    lh = (ds.get("lakehouse") or "").strip()
    s = ds.get("schema_name") or "dbo"
    t = ds["table_name"]
    if lh and lh.lower() != "lh_dq": return f"{lh}.{s}.{t}"   # another Lakehouse in this workspace (schema-enabled)
    return f"{s}.{t}" if s.lower() != "dbo" else t

def read_dataset(ds):
    """DataFrame of a dataset. A dataset with workspace_id + lakehouse_id is read by OneLake path (any workspace the
    running identity can read); otherwise by table name in the default Lakehouse. The tables are never written to."""
    ws = (ds.get("workspace_id") or "").strip(); lh = (ds.get("lakehouse_id") or "").strip()
    if ws and lh:
        return spark.read.format("delta").load(f"abfss://{ws}@onelake.dfs.fabric.microsoft.com/{lh}/Tables/{ds.get('schema_name') or 'dbo'}/{ds['table_name']}")
    return spark.table(table_ref(ds))

def load_dataset_df(dataset_id): return read_dataset(get_dataset(dataset_id))
def _cols(col): return [c.strip() for c in (col or "").split(",") if c.strip()]

# ---------------------------------------------------------------- row-level checks: return Column that is True when the row FAILS
def c_not_null(df, col, p):  return F.col(col).isNull() | (F.trim(F.col(col).cast("string")) == "")
def c_unique(df, col, p):
    cs = _cols(col); return F.count(F.lit(1)).over(Window.partitionBy(*[F.col(c) for c in cs])) > 1
def c_dup_rows(df, col, p):
    cols = [c for c in df.columns if c not in p.get("exclude", [])]
    h = F.sha2(F.concat_ws("||", *[F.coalesce(F.col(c).cast("string"), F.lit("<null>")) for c in cols]), 256)
    return F.count(F.lit(1)).over(Window.partitionBy(h)) > 1
def c_data_type(df, col, p):  return F.col(col).isNotNull() & F.expr(f"try_cast(`{col}` as {p['type']}) is null")
def c_regex(df, col, p):      return F.col(col).isNotNull() & ~F.col(col).cast("string").rlike(p["pattern"])
def c_allowed(df, col, p):    return F.col(col).isNotNull() & ~F.col(col).cast("string").isin(*[str(v) for v in p["values"]])
def c_range(df, col, p):
    f = F.lit(False)
    if p.get("min") is not None: f = f | (F.col(col) < p["min"])
    if p.get("max") is not None: f = f | (F.col(col) > p["max"])
    return F.col(col).isNotNull() & f
def c_expr(df, col, p):       return F.expr(f"NOT coalesce(({p['expr']}), true)")   # nulls do not fail; completeness covers them
ROW_CHECKS = {"not_null": c_not_null, "unique": c_unique, "duplicate_rows": c_dup_rows, "data_type": c_data_type,
              "regex": c_regex, "allowed_values": c_allowed, "range": c_range, "cross_column": c_expr, "custom_sql": c_expr}
REF_CHECKS = {"reference_match", "foreign_key"}            # evaluated through a left join to the parent / reference table

# ---------------------------------------------------------------- table-level checks: return (metric_value, passed)
def _cur_date(ctx, date_col):
    return ctx["df"].agg(F.max(date_col)).first()[0]
def t_row_count_min(ctx, col, p):
    n = ctx["df"].count(); return float(n), n >= p.get("min", 1)
def t_freshness(ctx, col, p):
    mx = ctx["df"].agg(F.max(col)).first()[0]
    if mx is None: return None, False
    hours = (ctx["as_of"] - mx).total_seconds() / 3600.0
    return round(hours, 2), hours <= p.get("sla_hours", ctx["ds"].get("sla_hours") or 24)
def t_volume_change(ctx, col, p):
    dc = p.get("date_col") or ctx["ds"]["load_date_column"]; cur = _cur_date(ctx, dc)
    if cur is None: return None, False
    n_cur = ctx["df"].filter(F.col(dc) == F.lit(cur)).count()
    base = (ctx["full"].filter(F.col(dc) < F.lit(cur)).groupBy(dc).count().orderBy(F.col(dc).desc()).limit(p.get("window", 7)))
    avg = base.agg(F.avg("count")).first()[0]
    if not avg: return 0.0, True
    chg = (n_cur - avg) / avg * 100.0
    return round(chg, 2), abs(chg) <= p.get("pct", 20)
def t_schema_drift(ctx, col, p):
    actual = {k: v for k, v in ctx["full"].dtypes}; exp = p["expected"]
    diffs = [c for c in exp if c not in actual] + [c for c in exp if c in actual and actual[c] != exp[c]]
    if not p.get("allow_added", False): diffs += [c for c in actual if c not in exp]
    return float(len(diffs)), len(diffs) == 0
def _src(ctx, p):
    s = load_dataset_df(p["source_dataset"]); flt = p.get("source_filter") or ctx.get("load_filter")
    return s.filter(flt) if flt else s
def t_recon_count(ctx, col, p):
    s, t = _src(ctx, p).count(), ctx["df"].count()
    if s == 0: return float(t), t == 0
    var = (t - s) / s * 100.0; return round(var, 3), abs(var) <= p.get("tolerance_pct", 0)
def t_recon_sum(ctx, col, p):
    sc = p.get("source_column", col)
    s = _src(ctx, p).agg(F.sum(sc)).first()[0] or 0; t = ctx["df"].agg(F.sum(col)).first()[0] or 0
    if float(s) == 0: return float(t), float(t) == 0
    var = (float(t) - float(s)) / float(s) * 100.0; return round(var, 3), abs(var) <= p.get("tolerance_pct", 0)
def t_anomaly(ctx, col, p):
    dc = p.get("date_col") or ctx["ds"]["load_date_column"]; cur = _cur_date(ctx, dc)
    if cur is None: return None, False
    agg = {"avg": F.avg, "sum": F.sum, "count": lambda c: F.count(F.lit(1))}[p.get("agg", "avg")]
    daily = ctx["full"].groupBy(dc).agg(agg(F.col(p["metric_col"])).cast("double").alias("m"))
    cur_v = daily.filter(F.col(dc) == F.lit(cur)).first()["m"]
    hist = daily.filter(F.col(dc) < F.lit(cur)).orderBy(F.col(dc).desc()).limit(p.get("window", 7)).agg(F.avg("m").alias("mu"), F.stddev("m").alias("sd")).first()
    if hist["mu"] is None or not hist["sd"]: return 0.0, True
    z = (cur_v - hist["mu"]) / hist["sd"]
    return round(z, 2), abs(z) <= p.get("z", 3)
TABLE_CHECKS = {"row_count_min": t_row_count_min, "freshness": t_freshness, "volume_change": t_volume_change, "schema_drift": t_schema_drift,
                "recon_count": t_recon_count, "recon_sum": t_recon_sum, "anomaly_zscore": t_anomaly}

# ---------------------------------------------------------------- cross-table SQL check (written in the app)
# params: {"tables": {"alias": "dataset_id", ...}, "sql": "SELECT ... FROM alias ..."}. The SQL returns the FAILING rows; each
# alias is a view of that dataset (the rule's own dataset = the rows of this run). Pass rate = share of the dataset's rows not returned.
MULTI_SQL = "multi_table_sql"
EXTRA_CHECKS = {MULTI_SQL: "Business rule"}                 # check types that exist in the engine but not in the dq_check_catalogue table
_SQL_WRITE = re.compile(r"\b(insert|update|delete|drop|alter|create|merge|truncate|grant|revoke|optimize|vacuum|refresh|msck|load|export)\b", re.I)
def multi_sql_text(p):
    """The single SELECT of a cross-table rule, or raises ValueError. String literals are not scanned."""
    txt = (p.get("sql") or "").strip().rstrip(";").strip()
    if not txt: raise ValueError("the rule has no SQL")
    bare = re.sub(r"'(?:[^'\\]|\\.)*'", "''", txt)
    if ";" in bare or not re.match(r"(?is)^\s*(select|with)\b", bare) or _SQL_WRITE.search(bare):
        raise ValueError("only one read-only SELECT statement is allowed")
    return txt
def multi_sql_failures(p, ctx):
    """Runs the rule's SELECT against views of the listed datasets; returns the DataFrame of failing rows."""
    txt, tabs, views = multi_sql_text(p), p.get("tables") or {}, []
    if not tabs: raise ValueError("no tables listed")
    try:
        for alias, ds_id in tabs.items():
            if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", str(alias)): raise ValueError(f"table name '{alias}' must be letters, digits and _")
            src = ctx["df"] if ds_id == ctx["ds"]["dataset_id"] else load_dataset_df(ds_id)
            src.createOrReplaceTempView(alias); views.append(alias)
        return spark.sql(txt).cache()                       # analysed now: the views are expanded into the plan
    finally:
        for v in views:
            try: spark.catalog.dropTempView(v)
            except Exception: pass

# ---------------------------------------------------------------- scoring
def rating_for(score, critical_failed):
    if critical_failed or score < 90: return "Poor"
    return "Good" if score >= 98 else "Needs attention"

# ---------------------------------------------------------------- the engine
# ---------------------------------------------------------------- config database (sqldb_dq_config): settings, suggestions, alerts
CFG_SQL_SERVER = "__SQL_SERVER__"
CFG_SQL_DB = "__SQL_DB__"
ENGINE_USER = "System (DQ engine)"
APP_URL = "https://high-petal-f2dfd5f1be-southeastasia.webapp.fabricapps.net"

def cfg_sql():
    """ODBC connection to the config database with the notebook identity's token."""
    import struct, pyodbc
    tok = notebookutils.credentials.getToken("https://database.windows.net/").encode("utf-16-le")
    return pyodbc.connect(f"Driver={{ODBC Driver 18 for SQL Server}};Server=tcp:{CFG_SQL_SERVER},1433;Database={CFG_SQL_DB};Encrypt=yes;TrustServerCertificate=no",
                          attrs_before={1256: struct.pack(f"<I{len(tok)}s", len(tok), tok)})

def _cfg_one(conn, sql, *args):
    cur = conn.cursor(); cur.execute(sql, *args); row = cur.fetchone()
    return dict(zip([c[0] for c in cur.description], row)) if row else {}

def _audit(conn, area, action, target, details, outcome):
    conn.cursor().execute("INSERT INTO dbo.audit_log (user_email, area, action, target, details, outcome) VALUES (?, ?, ?, ?, ?, ?)",
                          ENGINE_USER, area, action[:80], (target or "")[:400], (details or "")[:2000], outcome[:30])

_SHORT = lambda v, n=200: None if v is None else (str(v) if len(str(v)) <= n else str(v)[:n - 1] + "…")

def previous_stage_suggestions(conn, dataset_id, run_id, setting, rules_by_id, q_by_rid, flagged, key_expr, pk, pii):
    """
    For every quarantined record of this run: look the record up (by its key) in the dataset's previous stage, apply the
    same rule there, and write a verdict + plain suggestion to dbo.quarantine_suggestion (only the latest run is kept).
    Verdicts: source_issue (fails the same way in the previous stage: fix it at the source), changed_in_transformation
    (passes in the previous stage, value changed on the way), source_issue_and_changed, created_at_this_stage (not in
    the previous stage), combined_at_this_stage (same value passes there: e.g. duplicates made by a join), not_comparable.
    """
    cur = conn.cursor(); cur.fast_executemany = True
    cur.execute("DELETE FROM dbo.quarantine_suggestion WHERE dataset_id = ?", dataset_id)
    prev_id = (setting or {}).get("previous_stage") or ""
    if not prev_id or not q_by_rid: return 0
    out = []
    def add(rid, key, verdict, cur_v, prev_v, text): out.append((run_id, dataset_id, rid, (key or "")[:200], prev_id, verdict, _SHORT(cur_v), _SHORT(prev_v), text[:1000]))
    try:
        prev_df = read_dataset(get_dataset(prev_id))
    except Exception as ex:
        for rid, q in q_by_rid.items():
            for (k,) in q.select("record_key").distinct().collect():
                add(rid, k, "not_comparable", None, None, f"The previous stage {prev_id} could not be read ({str(ex)[:120]}), so the record could not be compared.")
        cur.executemany("INSERT INTO dbo.quarantine_suggestion (run_id, dataset_id, rule_id, record_key, previous_stage, verdict, current_value, previous_value, suggestion) VALUES (?,?,?,?,?,?,?,?,?)", out)
        return len(out)
    missing_pk = [c for c in pk if c not in prev_df.columns]
    prev_key = F.concat_ws("|", *[F.col(c).cast("string") for c in pk]) if pk and not missing_pk else None
    for rid, q in q_by_rid.items():
        r = rules_by_id[rid]; ct = r["check_type"]; cols = _cols(r["column_name"]); col = cols[0] if cols else ""
        keys = q.select("record_key").distinct()
        if prev_key is None:
            for (k,) in keys.collect():
                add(rid, k, "not_comparable", None, None, f"The key column(s) {', '.join(missing_pk) or '(none)'} are not in {prev_id}, so this record cannot be matched to the previous stage.")
            continue
        hide = col in pii
        val = lambda df: (F.sha2(F.col(col).cast("string"), 256) if hide else F.col(col).cast("string")) if col and col in df.columns else F.lit(None).cast("string")
        cur_vals = (flagged.filter(F.col(f"__f_{rid}")).select(key_expr.alias("record_key"), val(flagged).alias("cur_val"))
                    .dropDuplicates(["record_key"]))
        prev_fail = F.lit(None).cast("boolean")
        if ct in ROW_CHECKS and all(c in prev_df.columns for c in cols):
            try:
                expr = ROW_CHECKS[ct](prev_df, r["column_name"], json.loads(r["params_json"] or "{}")); prev_df.select(expr.alias("x")).schema
                prev_fail = expr
            except Exception:
                prev_fail = F.lit(None).cast("boolean")
        prev = (prev_df.select(prev_key.alias("record_key"), val(prev_df).alias("prev_val"), prev_fail.cast("int").alias("prev_fail"))
                .groupBy("record_key").agg(F.first("prev_val").alias("prev_val"), F.max("prev_fail").alias("prev_fail"), F.count(F.lit(1)).alias("prev_n")))
        rows = keys.join(cur_vals, "record_key", "left").join(prev, "record_key", "left").limit(MAX_QUARANTINE_PER_RULE).collect()
        show = lambda v: "(personal data, hidden)" if hide and v is not None else v
        txt = lambda v: "empty" if v is None else _SHORT(show(v), 60)
        col_txt = f"'{col}'" if col else "the record"
        for x in rows:
            k, cv, pv, pf, pn = x["record_key"], x["cur_val"], x["prev_val"], x["prev_fail"], x["prev_n"]
            if col and col not in prev_df.columns:
                add(rid, k, "not_comparable", show(cv), None, f"Column {col} does not exist in {prev_id}: it is created at this stage. Check the transformation that derives it.")
            elif pn is None:
                add(rid, k, "created_at_this_stage", show(cv), None, f"The record is not in the previous stage {prev_id}: it was added (or its key changed) when loading this stage. Check the load into this stage.")
            elif pf == 1 and (cv == pv):
                add(rid, k, "source_issue", show(cv), show(pv), f"The same value of {col_txt} already fails this rule in {prev_id}. The problem comes from the source: fix it there (or upstream); this stage only passed it on.")
            elif pf == 1:
                add(rid, k, "source_issue_and_changed", show(cv), show(pv), f"It fails in {prev_id} too, and {col_txt} changed on the way (previous: {txt(pv)}). Fix the source first, then review the transformation.")
            elif pf == 0 and cv != pv:
                add(rid, k, "changed_in_transformation", show(cv), show(pv), f"In {prev_id} {col_txt} passes this rule (value {txt(pv)}); it was changed between {prev_id} and this stage. Check the transformation into this stage.")
            elif pf == 0:
                add(rid, k, "combined_at_this_stage", show(cv), show(pv), f"The same value passes in {prev_id}. The failure comes from how rows were combined at this stage (for example duplicates from a join or an append). Check the load into this stage.")
            elif cv == pv:
                add(rid, k, "source_issue", show(cv), show(pv), f"{col_txt.capitalize()} has the same value in {prev_id}, so the problem most likely comes from the source. This rule type cannot be re-checked there automatically.")
            else:
                add(rid, k, "changed_in_transformation", show(cv), show(pv), f"{col_txt.capitalize()} differs from {prev_id} (previous: {txt(pv)}): it was changed between the two stages. Check the transformation.")
    if out:
        cur.executemany("INSERT INTO dbo.quarantine_suggestion (run_id, dataset_id, rule_id, record_key, previous_stage, verdict, current_value, previous_value, suggestion) VALUES (?,?,?,?,?,?,?,?,?)", out)
    return len(out)

def alert_run(conn, ds, setting, run_id, status, score, rows):
    """Records the run in the audit log and, when rules fail, e-mails the dataset's data owner and data engineers through
    the mail flow set in the app (dbo.app_setting alert_flow_url)."""
    dataset_id = ds["dataset_id"]
    failed = [x for x in rows if x["status"] in ("Fail", "Error")]
    _audit(conn, "Run", "Checks completed", dataset_id, f"{status} · score {score} · {len(failed)} of {len(rows)} rules failing · run {run_id}",
           "Completed" if status == "Passed" else "Failed" if status in ("Failed", "Error") else status)
    if not failed: return "no failures"
    # e-mail alerts are only sent when a mail flow is configured (dbo.app_setting alert_flow_url); otherwise they are off
    url = (_cfg_one(conn, "SELECT setting_value FROM dbo.app_setting WHERE setting_key = 'alert_flow_url'").get("setting_value") or "")
    if not url: return "e-mail alerts are off"
    s = setting or {}
    rcpt = list(dict.fromkeys(e.strip().lower() for e in (s.get("data_owner") or ds.get("owner_email") or "", s.get("data_engineer_1") or "", s.get("data_engineer_2") or "") if e and "@" in e))
    event = f"Rules failing ({status})"
    if not rcpt: return "no recipients"
    import html as _h, requests
    lines = "".join(f"<tr><td style='padding:3px 14px 3px 0'>{_h.escape(x['r']['rule_id'])}</td><td style='padding:3px 14px 3px 0'>{_h.escape(x['r']['severity'])}</td>"
                    f"<td style='padding:3px 14px 3px 0'>{_h.escape(x['r']['description'] or x['r']['check_type'])}</td><td>{x['pass_pct']}% (threshold {x['r']['threshold_pct']}%)</td></tr>"
                    for x in failed[:30])
    body = (f"<div style='font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#242424'><h2 style='font-size:18px'>{_h.escape(dataset_id)}: {status}, DQ score {score}</h2>"
            f"<p>{len(failed)} of {len(rows)} rules are failing in run {run_id}.</p><table style='border-collapse:collapse;font-size:13px'>"
            f"<tr><th align='left'>Rule</th><th align='left'>Severity</th><th align='left'>Check</th><th align='left'>Pass rate</th></tr>{lines}</table>"
            f"<p><a href='{APP_URL}'>Open the DQ Console</a> (Results and Quarantine tabs)</p>"
            f"<p style='color:#8a8a8a;font-size:12px'>You receive this because you are a data owner or data engineer of {_h.escape(dataset_id)}.</p></div>")
    try:
        r = requests.post(url, json={"to": ";".join(rcpt), "subject": f"[DQ] {status}: {dataset_id} · {len(failed)} rule(s) failing", "html": body,
                                     "datasetId": dataset_id, "event": event}, timeout=20)
        ok = r.status_code < 300
        _audit(conn, "Alerts", f"Alert e-mail {'sent' if ok else 'failed'}: {event}", dataset_id, f"to {', '.join(rcpt)}" + ("" if ok else f" · HTTP {r.status_code}"), "Completed" if ok else "Failed")
        return "sent" if ok else "failed"
    except Exception as ex:
        _audit(conn, "Alerts", f"Alert e-mail failed: {event}", dataset_id, f"to {', '.join(rcpt)} · {str(ex)[:200]}", "Failed"); return "failed"

def run_dq(dataset_id, pipeline_run_id="manual", load_filter="", as_of_ts=None):
    """Run every active rule of one dataset. Writes dq_run / dq_result / dq_quarantine. Never raises on rule failures
    (the caller decides about the gate); engine errors are recorded as status Error and re-raised."""
    as_of = dt.datetime.strptime(as_of_ts, "%Y-%m-%d %H:%M:%S") if as_of_ts else dt.datetime.now()
    run_id, start, run_date = str(uuid.uuid4()), dt.datetime.now(), as_of.date()
    ds = get_dataset(dataset_id)
    rules = [r.asDict() for r in spark.table("dq_rule").filter((F.col("dataset_id") == dataset_id) & F.col("is_active")).collect()]
    full = read_dataset(ds); df = full.filter(load_filter) if load_filter else full
    ctx = {"df": df, "full": full, "ds": ds, "as_of": as_of, "load_filter": load_filter}
    orig_cols = df.columns; pk = _cols(ds.get("primary_key")); pii = set(_cols(ds.get("pii_columns")))
    results, quarantine_dfs = {}, []
    try:
        # ---- 1. build row-level failure flags (joins for reference checks); validate each rule on its own
        base, flag_cols = df, {}
        for r in rules:
            rid, ct, col = r["rule_id"], r["check_type"], r["column_name"]
            try:
                p = json.loads(r["params_json"] or "{}")
                if ct in ROW_CHECKS:
                    # validate the rule by resolving its expression (.schema): no Spark job per rule, same errors for bad columns/types
                    flag = ROW_CHECKS[ct](base, col, p); base.select(flag.alias("x")).schema; flag_cols[rid] = flag
                elif ct in REF_CHECKS:
                    ref = (load_dataset_df(p["ref_dataset"]).select(F.col(p["ref_column"]).alias(f"__rk_{rid}")).distinct()
                           .withColumn(f"__rm_{rid}", F.lit(True)))
                    base = base.join(ref, F.col(col) == F.col(f"__rk_{rid}"), "left")
                    flag_cols[rid] = F.col(col).isNotNull() & F.col(f"__rm_{rid}").isNull()
                elif ct == MULTI_SQL: multi_sql_text(p)         # validated here, run in step 3b
                elif ct not in TABLE_CHECKS: raise ValueError(f"unknown check_type '{ct}'")
            except Exception as e:
                results[rid] = dict(r=r, checked=0, failed=0, pass_pct=0.0, metric=None, status="Error", keys="", err=str(e)[:500])
        flagged = base.select(*orig_cols, *[c.alias(f"__f_{k}") for k, c in flag_cols.items()]).cache()
        # ---- 2. ONE pass over the table for all row-level counts
        counts = flagged.agg(F.count(F.lit(1)).alias("__n"), *[F.sum(F.col(f"__f_{k}").cast("int")).alias(k) for k in flag_cols]).first().asDict()
        total = counts["__n"]
        masked = [(F.sha2(F.col(c).cast("string"), 256).alias(c) if c in pii else F.col(c)) for c in orig_cols]
        key_expr = F.concat_ws("|", *[F.col(c).cast("string") for c in pk]) if pk else F.sha2(F.to_json(F.struct(*orig_cols)), 256)
        q_by_rid = {}                                 # quarantined rows per rule (for the previous-stage suggestions)
        for r in rules:
            rid = r["rule_id"]
            if rid not in flag_cols: continue
            failed = int(counts.get(rid) or 0)
            pass_pct = 100.0 if total == 0 else round((total - failed) / total * 100.0, 2)
            keys = ""
            if failed and r["severity"] != "Info":      # Info = trend only, no quarantine
                reason = f"{r['description'] or r['check_type']}" + (f" [{r['column_name']}]" if r["column_name"] else "")
                q = (flagged.filter(F.col(f"__f_{rid}")).limit(MAX_QUARANTINE_PER_RULE)
                     .select(F.lit(run_id).alias("run_id"), F.lit(rid).alias("rule_id"), F.lit(dataset_id).alias("dataset_id"),
                             key_expr.alias("record_key"), F.to_json(F.struct(*masked)).alias("record_json"), F.lit(reason).alias("failure_reason"),
                             F.lit("New").alias("remediation_status"), F.lit(dt.datetime.now()).cast("timestamp").alias("quarantined_at"),
                             F.lit(run_date).cast("date").alias("run_date")).cache())
                keys = ",".join(x[0] for x in q.select("record_key").limit(20).collect()); quarantine_dfs.append(q); q_by_rid[rid] = q
            results[rid] = dict(r=r, checked=total, failed=failed, pass_pct=pass_pct, metric=None,
                                status="Pass" if pass_pct >= float(r["threshold_pct"]) else "Fail", keys=keys, err=None)
        # ---- 3b. cross-table SQL rules: the SELECT returns the failing rows (quarantined like any row-level failure)
        for r in rules:
            rid = r["rule_id"]
            if r["check_type"] != MULTI_SQL or rid in results: continue
            try:
                p = json.loads(r["params_json"] or "{}")
                bad = multi_sql_failures(p, ctx); cols = bad.columns
                failed = bad.count()
                pass_pct = 100.0 if total == 0 else max(0.0, round((total - failed) / total * 100.0, 2))
                keys = ""
                if failed and r["severity"] != "Info":
                    kc = [c for c in pk if c in cols]
                    k = F.concat_ws("|", *[F.col(f"`{c}`").cast("string") for c in kc]) if kc else F.sha2(F.to_json(F.struct(*[F.col(f"`{c}`") for c in cols])), 256)
                    mk = [(F.sha2(F.col(f"`{c}`").cast("string"), 256).alias(c) if c in pii else F.col(f"`{c}`")) for c in cols]
                    q = (bad.limit(MAX_QUARANTINE_PER_RULE)
                         .select(F.lit(run_id).alias("run_id"), F.lit(rid).alias("rule_id"), F.lit(dataset_id).alias("dataset_id"),
                                 k.alias("record_key"), F.to_json(F.struct(*mk)).alias("record_json"),
                                 F.lit(f"{r['description'] or 'Cross-table rule'}").alias("failure_reason"), F.lit("New").alias("remediation_status"),
                                 F.lit(dt.datetime.now()).cast("timestamp").alias("quarantined_at"), F.lit(run_date).cast("date").alias("run_date")).cache())
                    keys = ",".join(x[0] for x in q.select("record_key").limit(20).collect()); quarantine_dfs.append(q)
                results[rid] = dict(r=r, checked=total, failed=failed, pass_pct=pass_pct, metric=None,
                                    status="Pass" if pass_pct >= float(r["threshold_pct"]) else "Fail", keys=keys, err=None)
            except Exception as e:
                results[rid] = dict(r=r, checked=0, failed=0, pass_pct=0.0, metric=None, status="Error", keys="", err=str(e)[:500])
        # ---- 3. table-level checks
        for r in rules:
            rid = r["rule_id"]
            if r["check_type"] not in TABLE_CHECKS or rid in results: continue
            try:
                metric, ok = TABLE_CHECKS[r["check_type"]](ctx, r["column_name"], json.loads(r["params_json"] or "{}"))
                results[rid] = dict(r=r, checked=total, failed=0 if ok else 1, pass_pct=100.0 if ok else 0.0, metric=metric,
                                    status="Pass" if ok else "Fail", keys="", err=None)
            except Exception as e:
                results[rid] = dict(r=r, checked=0, failed=0, pass_pct=0.0, metric=None, status="Error", keys="", err=str(e)[:500])
        # ---- 4. score + persist
        rows = list(results.values())
        wsum = sum(x["r"]["weight"] for x in rows) or 1
        score = round(sum(x["r"]["weight"] * x["pass_pct"] for x in rows) / wsum, 2)
        crit = [x["r"]["rule_id"] for x in rows if x["r"]["severity"] == "Critical" and x["status"] in ("Fail", "Error")]
        status = "Failed" if crit else ("Error" if any(x["status"] == "Error" for x in rows) else ("Warning" if any(x["status"] == "Fail" for x in rows) else "Passed"))
        rating = rating_for(score, bool(crit))
        res_df = spark.createDataFrame([(run_id, x["r"]["rule_id"], dataset_id, x["r"]["dimension"], x["r"]["check_type"], x["r"]["column_name"],
                                         x["r"]["severity"], int(x["r"]["weight"]), int(x["checked"]), int(x["failed"]), float(x["pass_pct"]),
                                         None if x["metric"] is None else float(x["metric"]), float(x["r"]["threshold_pct"]), x["status"],
                                         x["keys"], x["err"], run_date, start) for x in rows], SCHEMAS["dq_result"])
        if "run_ts" not in spark.table("dq_result").columns:      # tables created before run_ts existed
            spark.sql("ALTER TABLE dq_result ADD COLUMNS (run_ts timestamp)")
        save_table(res_df, "dq_result")
        if quarantine_dfs: save_table(reduce(DataFrame.unionByName, quarantine_dfs), "dq_quarantine")
        end = dt.datetime.now()
        save_table(spark.createDataFrame([(run_id, pipeline_run_id, dataset_id, load_filter or "", run_date, start, end, status, score, rating,
                                           len(rows), sum(1 for x in rows if x["status"] != "Pass"), ",".join(crit))], SCHEMAS["dq_run"]), "dq_run")
        # ---- 5. previous-stage suggestions + audit/alert e-mail (config database). Never fails the run: the results are saved.
        try:
            conn = cfg_sql()
            try:
                setting = _cfg_one(conn, "SELECT * FROM dbo.dataset_setting WHERE dataset_id = ?", dataset_id)
                try:
                    n = previous_stage_suggestions(conn, dataset_id, run_id, setting, {r["rule_id"]: r for r in rules}, q_by_rid, flagged, key_expr, pk, pii)
                    print(f"{dataset_id}: {n} previous-stage suggestions" + (f" (vs {setting.get('previous_stage')})" if setting.get("previous_stage") else " (no previous stage set)"))
                except Exception as ex:
                    print(f"{dataset_id}: previous-stage suggestions skipped: {ex}")
                conn.commit()
                print(f"{dataset_id}: alert {alert_run(conn, ds, setting, run_id, status, score, rows)}")
                conn.commit()
            finally:
                conn.close()
        except Exception as ex:
            print(f"{dataset_id}: suggestions/alerts skipped: {ex}")
        flagged.unpersist()
        return dict(run_id=run_id, dataset_id=dataset_id, load_filter=load_filter, status=status, dq_score=score, rating=rating,
                    critical_failed_rules=crit, rules_total=len(rows), rules_failed=sum(1 for x in rows if x["status"] != "Pass"),
                    gate="BLOCK" if crit else "PASS")
    except Exception as e:                                   # engine error: never mark data as passed
        save_table(spark.createDataFrame([(run_id, pipeline_run_id, dataset_id, load_filter or "", run_date, start, dt.datetime.now(),
                                           "Error", 0.0, "Poor", len(rules), len(rules), "ENGINE_ERROR")], SCHEMAS["dq_run"]), "dq_run")
        raise

def exit_notebook(msg):
    try:
        import notebookutils; notebookutils.notebook.exit(msg)
    except ImportError:
        print("EXIT VALUE:", msg)

# ---------------------------------------------------------------- config sync: the app's changes -> the DQ tables
# The app's functions write datasets, rules and profiles straight into the live tables of the config database (dbo.cfg_*),
# so they show in the app at once. sync_config() brings the DQ tables in lh_dq up to date with them. It runs at the start of
# every check job (pl_dq_master "Sync config", nb_dq_run_selected) and at its end (build_reporting), so a change made while a
# job runs is applied when that job finishes. Older app versions write edit rows (dbo.dataset_edit / rule_edit /
# remediation_edit, applied = 0): those are validated and applied here too, as before.
SYNC_DELETE_MARK = "__dq_action__:delete"
SYNC_HISTORY_TABLES = ("dq_run", "dq_result", "dq_quarantine", "dq_profile", "dq_score_daily", "dq_dimension_daily", "dq_rule_coverage")
SYNC_LAYERS = (None, "", "Bronze", "Silver", "Gold", "Reference")
SYNC_STATUSES = ("New", "In review", "Fixed", "Accepted")
CFG_DS_COLS = ["dataset_id", "lakehouse", "schema_name", "table_name", "layer", "domain", "primary_key", "owner_email", "sla_hours",
               "load_date_column", "pii_columns", "is_active", "workspace_id", "lakehouse_id", "workspace_name", "onboarded_at"]
CFG_RULE_COLS = ["rule_id", "dataset_id", "column_name", "dimension", "check_type", "params_json", "threshold_pct", "severity", "weight",
                 "is_active", "description", "version", "modified_by"]

def _sql_list(vals): return ",".join("'" + str(v).replace("'", "''") + "'" for v in vals)

def _plain(v):
    """pyodbc / Spark values as plain Python (Decimal -> float, datetime -> 'YYYY-MM-DD HH:MM:SS')."""
    if hasattr(v, "is_finite"): return float(v)
    if isinstance(v, dt.datetime): return v.strftime("%Y-%m-%d %H:%M:%S")
    return v

def _delta_upsert(table, key, rows):
    """Merge full-row dicts into a Delta table, casting every value to the target column type."""
    from delta.tables import DeltaTable
    target = spark.table(table)
    names = [f.name for f in target.schema]
    data = [tuple(None if r.get(c) is None else str(r.get(c)) for c in names) for r in rows]
    src = spark.createDataFrame(data, schema=", ".join(f"`{c}` string" for c in names))
    src = src.select(*[F.col(f"`{f.name}`").cast(f.dataType).alias(f.name) for f in target.schema])
    (DeltaTable.forName(spark, table).alias("t").merge(src.alias("s"), f"t.{key} = s.{key}")
        .whenMatchedUpdate(set={c: f"s.`{c}`" for c in names if c != key}).whenNotMatchedInsertAll().execute())

def delete_datasets(ids, keep):
    """Permanent delete of datasets: the registration, the rules and the whole history (runs, results, quarantine, profile,
    reporting rows), plus the sweep of rows of ANY dataset that is not registered (an interrupted earlier delete).
    ONE DELETE statement per table, all tables at the same time (each is its own Delta table, so they do not conflict).
    Profiles of unregistered datasets younger than a day are kept (an onboarding that is still going on).
    The monitored tables themselves are never touched. Returns {table: rows removed}."""
    from concurrent.futures import ThreadPoolExecutor
    gone = f"dataset_id IN ({_sql_list(ids)})"
    stray = f"dataset_id NOT IN ({_sql_list(keep)})" if keep else "true"
    conds = {"dq_dataset": gone}
    for t in ("dq_rule",) + SYNC_HISTORY_TABLES:
        conds[t] = f"({gone}) OR ({stray} AND profiled_at < current_timestamp() - INTERVAL 1 DAY)" if t == "dq_profile" else f"({gone}) OR ({stray})"
    def one(item):
        table, cond = item
        try:
            r = spark.sql(f"DELETE FROM {table} WHERE {cond}").collect()
            return table, int(r[0][0]) if r and r[0][0] is not None else 0
        except Exception as ex:
            print(f"{table}: not deleted ({str(ex)[:160]})")
            return table, 0
    with ThreadPoolExecutor(max_workers=len(conds)) as pool:
        return dict(pool.map(one, conds.items()))

def _cfg_put(conn, table, key, cols, rows, synced=True, extra=None):
    """Upsert rows (dicts) into a live config table; synced=True marks them as already in the DQ tables."""
    if not rows: return
    extra = extra or {}
    allc = cols + list(extra)
    set_ = ", ".join(f"t.{c} = s.{c}" for c in allc if c != key) + ", t.updated_at = s.updated_at" + (", t.synced_at = s.updated_at" if synced else "")
    ins_c = ", ".join(allc + ["updated_at"] + (["synced_at"] if synced else []))
    ins_v = ", ".join([f"s.{c}" for c in allc] + ["s.updated_at"] + (["s.updated_at"] if synced else []))
    src_cols = ", ".join(f"? AS {c}" for c in allc) + ", SYSUTCDATETIME() AS updated_at"
    sql = (f"MERGE dbo.{table} AS t USING (SELECT {src_cols}) AS s ON t.{key} = s.{key} "
           f"WHEN MATCHED THEN UPDATE SET {set_} WHEN NOT MATCHED THEN INSERT ({ins_c}) VALUES ({ins_v});")
    cur = conn.cursor()
    for r in rows:
        vals = [r.get(c) for c in cols] + [extra[c](r) for c in extra]
        cur.execute(sql, *[_plain(v) if not isinstance(v, bool) else int(v) for v in vals])

def _cfg_table_ready(conn, name):
    return bool(conn.cursor().execute(f"select object_id('dbo.{name}')").fetchone()[0])

def sync_config(verbose=True):
    """Brings the DQ tables up to date with the app's changes. Never raises for one bad edit (it is logged as Refused).
    Returns a summary dict."""
    conn = cfg_sql()
    try:
        out = _sync_config(conn, verbose)
        conn.commit()
        return out
    finally:
        conn.close()

def _sync_config(conn, verbose):
    from delta.tables import DeltaTable
    NOW = dt.datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")
    say = print if verbose else (lambda *a, **k: None)
    live = _cfg_table_ready(conn, "cfg_dataset") and _cfg_table_ready(conn, "cfg_rule")
    snapshot = conn.cursor().execute("select sysutcdatetime()").fetchone()[0]

    def read_sql(q, *args):
        cur = conn.cursor(); cur.execute(q, *args); cols = [c[0] for c in cur.description]
        return [{k: _plain(v) for k, v in zip(cols, row)} for row in cur.fetchall()]

    for _c, _t in (("workspace_id", "string"), ("lakehouse_id", "string"), ("workspace_name", "string"), ("onboarded_at", "timestamp")):
        if _c not in spark.table("dq_dataset").columns: spark.sql(f"ALTER TABLE dq_dataset ADD COLUMNS ({_c} {_t})")
    spark.sql("""create table if not exists dq_config_log (log_ts timestamp, source string, edit_id int, item_key string,
                 outcome string, message string) using delta""")

    # ---- seed the live tables the first time (they start as a copy of the DQ tables)
    seeded = {}
    if live:
        if not conn.cursor().execute("select count(*) from dbo.cfg_dataset").fetchone()[0]:
            rows = [r.asDict() for r in spark.table("dq_dataset").collect()]
            _cfg_put(conn, "cfg_dataset", "dataset_id", CFG_DS_COLS, rows, synced=True); seeded["datasets"] = len(rows)
        if not conn.cursor().execute("select count(*) from dbo.cfg_rule").fetchone()[0]:
            rows = [r.asDict() for r in spark.table("dq_rule").collect()]
            _cfg_put(conn, "cfg_rule", "rule_id", CFG_RULE_COLS, rows, synced=True); seeded["rules"] = len(rows)
        if _cfg_table_ready(conn, "cfg_check_catalogue"):
            cat = [(r.check_type, r.dimension) for r in spark.table("dq_check_catalogue").select("check_type", "dimension").distinct().collect()]
            cat += [(k, v) for k, v in EXTRA_CHECKS.items() if k not in {c[0] for c in cat}]
            cur = conn.cursor(); cur.execute("delete from dbo.cfg_check_catalogue")
            if cat: cur.executemany("insert into dbo.cfg_check_catalogue (check_type, dimension) values (?, ?)", cat)
        conn.commit()
        if seeded: say("live config seeded from the DQ tables:", seeded)

    # ---- what is waiting
    pending = {t: read_sql(f"select * from dbo.{t} where applied = 0 order by edit_id") for t in ("dataset_edit", "rule_edit", "remediation_edit")}
    live_ds = read_sql("select * from dbo.cfg_dataset where synced_at is null or synced_at < updated_at") if live else []
    live_rules = read_sql("select * from dbo.cfg_rule where synced_at is null or synced_at < updated_at") if live else []
    purges = read_sql("select purge_id, dataset_id from dbo.cfg_dataset_purge where purged_at is null") if _cfg_table_ready(conn, "cfg_dataset_purge") else []
    profiles = read_sql("select * from dbo.cfg_profile where synced_at is null") if _cfg_table_ready(conn, "cfg_profile") else []
    live_ids = {r["dataset_id"] for r in read_sql("select dataset_id from dbo.cfg_dataset")} if live else None
    if not any(pending.values()) and not live_ds and not live_rules and not purges and not profiles:
        say("config sync: nothing to apply")
        return {"applied": 0, "refused": 0, "superseded": 0, "seeded": seeded}

    catalogue = {**EXTRA_CHECKS, **{r.check_type: r.dimension for r in spark.table("dq_check_catalogue").collect()}}
    existing_ds = {r.dataset_id: r.asDict() for r in spark.table("dq_dataset").collect()}
    dataset_ids = set(existing_ds) | (live_ids or set())
    _rules0 = spark.table("dq_rule").collect()
    rule_version = {r.rule_id: (r.version or 0) for r in _rules0}
    rule_dataset = {r.rule_id: r.dataset_id for r in _rules0}
    if live:
        for r in read_sql("select rule_id, dataset_id, version from dbo.cfg_rule"):
            rule_dataset[r["rule_id"]] = r["dataset_id"]; rule_version[r["rule_id"]] = max(rule_version.get(r["rule_id"], 0), r["version"] or 0)

    log, processed, GONE = [], {"dataset_edit": [], "rule_edit": [], "remediation_edit": []}, set()
    def note(source, e, key, outcome, msg=""):
        log.append((NOW, source, int(e["edit_id"]), key, outcome, msg)); processed[source].append(int(e["edit_id"]))
    def live_note(source, key, outcome, msg=""): log.append((NOW, source, 0, key, outcome, msg))
    def last_valid(valid, source, keyname):
        newest = {}
        for e in valid: newest[e[keyname]] = e
        for e in valid:
            if newest[e[keyname]] is not e: note(source, e, e[keyname], "Superseded", "a newer edit for the same item exists")
        return list(newest.values())
    def split_cols(s): return [x.strip() for x in (s or "").split(",") if x.strip()]
    def ids_for(e):
        old = existing_ds.get(e.get("dataset_id")) or {}
        return ((e.get("workspace_id") or old.get("workspace_id") or "").strip(), (e.get("lakehouse_id") or old.get("lakehouse_id") or "").strip())
    _wsn = {}
    def ws_name(wsid):
        if not wsid: return None
        if wsid not in _wsn:
            try:
                import sempy.fabric as _fab
                _wsn[wsid] = _fab.resolve_workspace_name(wsid)
            except Exception:
                _wsn[wsid] = None
        return _wsn[wsid]
    def next_rule_id(dataset_id):
        own = sorted(rid for rid, ds in rule_dataset.items() if ds == dataset_id)
        prefix = re.sub(r"-\d+$", "", own[0]) if own else "R-USR"
        nums = [int(x.rsplit("-", 1)[1]) for x in rule_dataset if x.startswith(prefix + "-") and x.rsplit("-", 1)[1].isdigit()]
        new_id = f"{prefix}-{(max(nums) if nums else 0) + 1:03d}"
        rule_dataset[new_id] = dataset_id
        return new_id

    # ---- 1. legacy dataset edits (older app versions)
    valid, deletes = [], {}
    for e in pending["dataset_edit"]:
        did = (e.get("dataset_id") or "").strip()
        if (e.get("domain") or "").startswith(SYNC_DELETE_MARK):
            if not did: note("dataset_edit", e, "?", "Refused", "dataset_id is required"); continue
            for v in [v for v in valid if (v.get("dataset_id") or "").strip() == did]:
                valid.remove(v); note("dataset_edit", v, did, "Superseded", "the dataset was deleted")
            deletes.setdefault(did, []).append(e)
            dataset_ids.discard(did); existing_ds.pop(did, None)
            for rid in [r for r, ds in rule_dataset.items() if ds == did]: rule_dataset.pop(rid); rule_version.pop(rid, None)
            continue
        errs = []
        for f in ("dataset_id", "table_name"):
            if not (e.get(f) or "").strip(): errs.append(f"{f} is required")
        if e.get("layer") not in SYNC_LAYERS: errs.append(f"layer '{e.get('layer')}' must be Bronze, Silver, Gold or Reference")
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

    # ---- 2. deletes: legacy delete edits + the app's delete queue (dbo.cfg_dataset_purge). Only explicit requests delete.
    # A dataset deleted and onboarded again before this sync loses its OLD history here and is registered again in step 3.
    purge_ids = {p["dataset_id"] for p in purges}
    valid_ids = {(v.get("dataset_id") or "").strip() for v in valid}
    targets = set(deletes) | purge_ids
    if targets:
        base = (live_ids - set(deletes)) if live_ids is not None else dataset_ids
        keep = sorted(base | valid_ids)
        _t = dt.datetime.utcnow()
        removed = delete_datasets(sorted(targets), keep)
        say(f"deleted in {(dt.datetime.utcnow() - _t).total_seconds():.1f}s:", removed)
        what = ", ".join(f"{k} {v}" for k, v in removed.items() if v)
        for did, edits in deletes.items():
            for k, e in enumerate(edits):
                note("dataset_edit", e, did, "Applied", ("deleted with history: " + what if what else "already deleted, nothing left to remove") if k == 0 else "same delete asked again")
        for did in sorted(purge_ids - set(deletes)):
            live_note("cfg_dataset", did, "Applied", "deleted with history: " + what if what else "already deleted, nothing left to remove")
        _c = conn.cursor()
        if purges: _c.executemany("update dbo.cfg_dataset_purge set purged_at = sysutcdatetime() where purge_id = ?", [(p["purge_id"],) for p in purges])
        if deletes and live:                                     # a legacy delete removes the live rows too
            for did in deletes:
                if did not in valid_ids:
                    _c.execute("delete from dbo.cfg_rule where dataset_id = ?", did); _c.execute("delete from dbo.cfg_dataset where dataset_id = ?", did)
        _not_in = f"dataset_id not in ({','.join('?' * len(keep))})" if keep else "1 = 1"
        gone = {t: [r[0] for r in _c.execute(f"select edit_id from dbo.{t} where {_not_in}", *keep).fetchall()]
                for t in ("dataset_edit", "rule_edit", "remediation_edit")}
        for t, ids_ in gone.items():
            if ids_: _c.execute(f"delete from dbo.{t} where {_not_in}", *keep)
        if _c.execute("select object_id('dbo.quarantine_assignment')").fetchone()[0]:
            _c.execute(f"delete from dbo.quarantine_assignment where {_not_in}", *keep)
        conn.commit()
        _gone_cond = F.lit(False)
        for t, ids_ in gone.items():
            if ids_: _gone_cond = _gone_cond | ((F.col("source") == t) & F.col("edit_id").isin(ids_))
        if any(gone.values()): DeltaTable.forName(spark, "dq_config_log").delete(_gone_cond)
        GONE = {(t, i) for t, v in gone.items() for i in v}
        dataset_ids = set(keep)
        # live rows of a re-onboarded dataset must be written again (its old dq_dataset / dq_rule rows were just removed)
        if live:
            back = sorted(targets & set(keep))
            if back:
                known_ds = {r["dataset_id"] for r in live_ds}; known_r = {r["rule_id"] for r in live_rules}
                live_ds += [r for r in read_sql(f"select * from dbo.cfg_dataset where dataset_id in ({','.join('?' * len(back))})", *back) if r["dataset_id"] not in known_ds]
                live_rules += [r for r in read_sql(f"select * from dbo.cfg_rule where dataset_id in ({','.join('?' * len(back))})", *back) if r["rule_id"] not in known_r]

    # ---- 3. datasets: legacy edits + the app's live changes -> dq_dataset
    rows = []
    for e in last_valid(valid, "dataset_edit", "dataset_id"):
        did = e["dataset_id"].strip()
        rows.append({"dataset_id": did, "lakehouse": e.get("lakehouse") or "lh_dq", "schema_name": e.get("schema_name") or "dbo",
                     "table_name": e["table_name"].strip(), "layer": e.get("layer"), "domain": e.get("domain"), "primary_key": e.get("primary_key"),
                     "owner_email": e.get("owner_email"), "sla_hours": e.get("sla_hours"), "load_date_column": e.get("load_date_column"),
                     "pii_columns": e.get("pii_columns"), "is_active": bool(e.get("is_active")), "workspace_id": ids_for(e)[0] or None, "lakehouse_id": ids_for(e)[1] or None,
                     "workspace_name": ws_name(ids_for(e)[0]) or (existing_ds.get(did) or {}).get("workspace_name"),
                     "onboarded_at": (existing_ds.get(did) or {}).get("onboarded_at") or NOW})
        note("dataset_edit", e, e["dataset_id"], "Applied", "")
        dataset_ids.add(did)
    legacy_ds = list(rows)
    for r in live_ds:
        if r["dataset_id"] in {x["dataset_id"] for x in legacy_ds}: continue
        rows.append({c: r.get(c) for c in CFG_DS_COLS} | {"is_active": bool(r.get("is_active"))})
        live_note("cfg_dataset", r["dataset_id"], "Applied", "")
    if rows: _delta_upsert("dq_dataset", "dataset_id", rows)
    if legacy_ds and live: _cfg_put(conn, "cfg_dataset", "dataset_id", CFG_DS_COLS, legacy_ds, synced=True)

    # ---- 4. rules: legacy edits + live changes -> dq_rule
    valid = []
    for e in pending["rule_edit"]:
        errs = []
        if not (e.get("rule_id") or "").strip(): errs.append("rule_id is required")
        if e.get("dataset_id") not in dataset_ids: errs.append(f"unknown dataset_id '{e.get('dataset_id')}'")
        if e.get("check_type") not in catalogue: errs.append(f"unknown check_type '{e.get('check_type')}'")
        if e.get("severity") not in WEIGHT: errs.append(f"severity '{e.get('severity')}' must be Critical, Warning or Info")
        thr = e.get("threshold_pct")
        if thr is None or not (0 <= float(thr) <= 100): errs.append(f"threshold_pct '{thr}' must be between 0 and 100")
        if e.get("params_json"):
            try:
                if not isinstance(json.loads(e["params_json"]), dict): errs.append("params_json must be a JSON object")
            except Exception: errs.append("params_json is not valid JSON")
        if errs: note("rule_edit", e, e.get("rule_id") or "?", "Refused", "; ".join(errs))
        else:
            if e["rule_id"].strip().upper().startswith("NEW-"): e["rule_id"] = next_rule_id(e["dataset_id"])
            valid.append(e)
    rows = []
    for e in last_valid(valid, "rule_edit", "rule_id"):
        rid = e["rule_id"].strip()
        rows.append({"rule_id": rid, "dataset_id": e["dataset_id"], "column_name": e.get("column_name"),
                     "dimension": e.get("dimension") or catalogue[e["check_type"]], "check_type": e["check_type"],
                     "params_json": e.get("params_json") or "{}", "threshold_pct": e["threshold_pct"], "severity": e["severity"],
                     "weight": e.get("weight") or WEIGHT[e["severity"]], "is_active": bool(e.get("is_active")),
                     "description": e.get("description"), "version": rule_version.get(rid, 0) + 1,
                     "modified_by": e.get("modified_by") or "dq_app", "modified_at": e.get("modified_at") or NOW})
        note("rule_edit", e, rid, "Applied", "")
    legacy_rules = list(rows)
    for r in live_rules:
        if r["rule_id"] in {x["rule_id"] for x in legacy_rules} or r["dataset_id"] not in dataset_ids: continue
        rows.append({c: r.get(c) for c in CFG_RULE_COLS} | {"is_active": bool(r.get("is_active")), "modified_at": r.get("updated_at") or NOW})
        live_note("cfg_rule", r["rule_id"], "Applied", "")
    if rows: _delta_upsert("dq_rule", "rule_id", rows)
    if legacy_rules and live: _cfg_put(conn, "cfg_rule", "rule_id", CFG_RULE_COLS, legacy_rules, synced=True)

    # ---- 5. quarantine status (the app writes remediation_edit; the newest click per record wins)
    rkey = lambda e: f"{e.get('dataset_id')}/{e.get('rule_id')}/{e.get('record_key')}"
    valid = []
    for e in pending["remediation_edit"]:
        if e.get("status") not in SYNC_STATUSES:
            note("remediation_edit", e, rkey(e), "Refused", f"status '{e.get('status')}' must be one of {', '.join(SYNC_STATUSES)}")
        else:
            e["rkey"] = rkey(e); valid.append(e)
    latest = last_valid(valid, "remediation_edit", "rkey")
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

    # ---- 6. profiles made by the app -> dq_profile
    if profiles:
        names = ["dataset_id", "column_name", "data_type", "row_count", "null_count", "null_pct", "distinct_count", "min_value", "max_value", "top_values", "top_patterns", "profiled_at"]
        prow = [tuple(None if v is None else str(v) for v in (p["dataset_id"], p["column_name"], p["data_type"], p["row_count"], p["null_count"], p["null_pct"],
                p["distinct_count"], p["min_value"], p["max_value"], p["top_values"], "[]", p["profiled_at"])) for p in profiles]
        pdf = spark.createDataFrame(prow, ", ".join(f"{n} string" for n in names))
        target = spark.table("dq_profile").schema
        pdf = pdf.select(*[(F.col(f.name) if f.name in names else F.lit(None)).cast(f.dataType).alias(f.name) for f in target])
        pdf.write.format("delta").mode("append").saveAsTable("dq_profile")
        conn.cursor().executemany("update dbo.cfg_profile set synced_at = sysutcdatetime() where profile_id = ?", [(p["profile_id"],) for p in profiles])

    # ---- 7. log, mark everything applied
    log_rows = [l for l in log if (l[1], l[2]) not in GONE]
    if log_rows:
        spark.createDataFrame(log_rows, schema="log_ts string, source string, edit_id int, item_key string, outcome string, message string") \
             .withColumn("log_ts", F.col("log_ts").cast("timestamp")).write.mode("append").insertInto("dq_config_log")
    cur = conn.cursor()
    for table, ids in processed.items():
        if ids: cur.executemany(f"UPDATE dbo.{table} SET applied = 1 WHERE edit_id = ?", [(i,) for i in ids])
    if live:   # only rows read above, and not changed again since (updated_at <= the snapshot)
        if live_ds: cur.executemany("update dbo.cfg_dataset set synced_at = updated_at where dataset_id = ? and updated_at <= ?", [(r["dataset_id"], snapshot) for r in live_ds])
        if live_rules: cur.executemany("update dbo.cfg_rule set synced_at = updated_at where rule_id = ? and updated_at <= ?", [(r["rule_id"], snapshot) for r in live_rules])
    conn.commit()
    summary = {"applied": sum(1 for l in log if l[4] == "Applied"), "refused": sum(1 for l in log if l[4] == "Refused"),
               "superseded": sum(1 for l in log if l[4] == "Superseded"), "seeded": seeded,
               "live": {"datasets": len(live_ds), "rules": len(live_rules), "deleted": len(purges), "profiles": len(profiles)}}
    say("config sync:", summary)
    for l in log:
        if l[4] == "Refused": say("REFUSED", l[1], l[2], l[3], "->", l[5])
    return summary

# ---------------------------------------------------------------- reporting tables (Power BI Direct Lake reads these)
def build_reporting():
    # changes saved in the app while the checks ran are applied now, at the end of the job
    try: sync_config(verbose=False)
    except Exception as ex: print(f"config sync skipped: {str(ex)[:300]}")
    spark.sql("""
      CREATE OR REPLACE TEMP VIEW v_latest_run AS
      SELECT * FROM (SELECT r.*, row_number() OVER (PARTITION BY dataset_id, run_date ORDER BY end_ts DESC) rn FROM dq_run r) WHERE rn = 1""")
    sd = spark.sql("""
      SELECT r.run_date, r.run_id, r.dataset_id, d.layer, d.domain, d.owner_email, r.status, r.dq_score, r.rating,
             r.rules_total, r.rules_failed, r.critical_failed_rules, (r.critical_failed_rules <> '') AS has_critical_failure
      FROM v_latest_run r JOIN dq_dataset d ON d.dataset_id = r.dataset_id""")
    dim = spark.sql("""
      SELECT r.run_date, r.dataset_id, x.dimension, round(sum(x.weight * x.pass_pct) / sum(x.weight), 2) AS dimension_score,
             sum(CASE WHEN x.status <> 'Pass' THEN 1 ELSE 0 END) AS rules_failed, count(*) AS rules_total
      FROM v_latest_run r JOIN dq_result x ON x.run_id = r.run_id GROUP BY r.run_date, r.dataset_id, x.dimension""")
    cov = spark.sql("""
      SELECT d.dataset_id, d.layer, d.domain, count(r.rule_id) AS active_rules,
             sum(CASE WHEN r.severity = 'Critical' THEN 1 ELSE 0 END) AS critical_rules, count(DISTINCT r.dimension) AS dimensions_covered
      FROM dq_dataset d LEFT JOIN dq_rule r ON r.dataset_id = d.dataset_id AND r.is_active GROUP BY d.dataset_id, d.layer, d.domain""")
    # the three tables are independent: write them at the same time
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=3) as _pool:
        list(_pool.map(lambda x: save_table(x[0], x[1], "overwrite"), [(sd, "dq_score_daily"), (dim, "dq_dimension_daily"), (cov, "dq_rule_coverage")]))
    print("reporting tables built: dq_score_daily, dq_dimension_daily, dq_rule_coverage")

# ---------------------------------------------------------------- profiling + rule suggestion
def profile_dataset(dataset_id, top_n=5):
    ds = get_dataset(dataset_id); df = read_dataset(ds); n = df.count(); now = dt.datetime.now(); rows = []
    for name, typ in df.dtypes:
        c = F.col(name)
        a = df.agg(F.sum(c.isNull().cast("int")).alias("nulls"), F.approx_count_distinct(c).alias("dc"),
                   F.min(c.cast("string")).alias("mn"), F.max(c.cast("string")).alias("mx")).first()
        top = [(str(r[0]), r[1]) for r in df.groupBy(c).count().orderBy(F.col("count").desc()).limit(top_n).collect()]
        pats = []
        if typ == "string":
            pat = F.regexp_replace(F.regexp_replace(F.regexp_replace(c, "[A-Za-z]", "A"), "[0-9]", "9"), "\\s", "_")
            pats = [(str(r[0]), r[1]) for r in df.filter(c.isNotNull()).groupBy(pat.alias("p")).count().orderBy(F.col("count").desc()).limit(top_n).collect()]
        rows.append((dataset_id, name, typ, n, int(a["nulls"] or 0), round((a["nulls"] or 0) / n * 100, 2) if n else 0.0, int(a["dc"]),
                     a["mn"], a["mx"], json.dumps(top), json.dumps(pats), now))
    prof = spark.createDataFrame(rows, SCHEMAS["dq_profile"]); save_table(prof, "dq_profile"); return prof

def suggest_rules(dataset_id):
    """Draft rules from the latest profile (steward reviews, then copies into dq_rule / the CSV)."""
    ds = get_dataset(dataset_id); pk = set(_cols(ds.get("primary_key")))
    prof = [r.asDict() for r in spark.table("dq_profile").filter(F.col("dataset_id") == dataset_id).orderBy(F.col("profiled_at").desc()).collect()]
    seen, out = set(), []
    for p in prof:
        if p["column_name"] in seen: continue
        seen.add(p["column_name"]); col, n = p["column_name"], p["row_count"]
        def add(ct, dim, params, thr, sev, why): out.append((f"S-{dataset_id}-{col}-{ct}", dataset_id, col, dim, ct, json.dumps(params), thr, sev, WEIGHT[sev], False, why))
        if p["null_pct"] == 0.0 and n: add("not_null", "Completeness", {}, 100.0, "Critical" if col in pk else "Warning", "no nulls observed")
        if col in pk and p["distinct_count"] >= n * 0.99: add("unique", "Uniqueness", {}, 100.0, "Critical", "key column is unique")
        if p["data_type"] in ("int", "bigint", "double") or p["data_type"].startswith("decimal"):
            try:
                if p["min_value"] is not None and float(p["min_value"]) >= 0: add("range", "Validity", {"min": 0}, 99.5, "Warning", "no negative values observed")
            except ValueError: pass
        if p["data_type"] == "string" and 0 < p["distinct_count"] <= 12 and n >= 100:
            vals = [v for v, _ in json.loads(p["top_values"]) if v != "None"]
            if p["distinct_count"] <= len(vals) + 1: add("allowed_values", "Validity", {"values": vals}, 99.5, "Warning", "low-cardinality column")
        pats = json.loads(p["top_patterns"] or "[]")
        if pats and p["distinct_count"] > 12 and pats[0][1] >= 0.95 * max(n - (p["null_count"] or 0), 1) and len(pats[0][0]) <= 30:
            rx = "".join("[A-Za-z]" if ch == "A" else "[0-9]" if ch == "9" else re.escape(ch.replace("_", " ")) for ch in pats[0][0])
            add("regex", "Validity", {"pattern": f"^{rx}$"}, 99.0, "Warning", "one dominant format observed")
    return spark.createDataFrame(out, "rule_id string, dataset_id string, column_name string, dimension string, check_type string, "
                                       "params_json string, threshold_pct double, severity string, weight int, is_active boolean, description string")