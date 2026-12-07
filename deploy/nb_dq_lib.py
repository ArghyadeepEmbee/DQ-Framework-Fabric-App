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

# ---------------------------------------------------------------- scoring
def rating_for(score, critical_failed):
    if critical_failed or score < 90: return "Poor"
    return "Good" if score >= 98 else "Needs attention"

# ---------------------------------------------------------------- the engine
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
                elif ct not in TABLE_CHECKS: raise ValueError(f"unknown check_type '{ct}'")
            except Exception as e:
                results[rid] = dict(r=r, checked=0, failed=0, pass_pct=0.0, metric=None, status="Error", keys="", err=str(e)[:500])
        flagged = base.select(*orig_cols, *[c.alias(f"__f_{k}") for k, c in flag_cols.items()]).cache()
        # ---- 2. ONE pass over the table for all row-level counts
        counts = flagged.agg(F.count(F.lit(1)).alias("__n"), *[F.sum(F.col(f"__f_{k}").cast("int")).alias(k) for k in flag_cols]).first().asDict()
        total = counts["__n"]
        masked = [(F.sha2(F.col(c).cast("string"), 256).alias(c) if c in pii else F.col(c)) for c in orig_cols]
        key_expr = F.concat_ws("|", *[F.col(c).cast("string") for c in pk]) if pk else F.sha2(F.to_json(F.struct(*orig_cols)), 256)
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
                keys = ",".join(x[0] for x in q.select("record_key").limit(20).collect()); quarantine_dfs.append(q)
            results[rid] = dict(r=r, checked=total, failed=failed, pass_pct=pass_pct, metric=None,
                                status="Pass" if pass_pct >= float(r["threshold_pct"]) else "Fail", keys=keys, err=None)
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

# ---------------------------------------------------------------- reporting tables (Power BI Direct Lake reads these)
def build_reporting():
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