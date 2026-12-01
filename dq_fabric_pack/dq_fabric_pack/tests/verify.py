"""Independent verification: recompute row-level rule failures with pandas from the CSVs and compare with the engine's dq_result."""
import os, re, sys, shutil, tempfile
import pandas as pd
from pyspark.sql import SparkSession
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE); SRC = os.path.join(ROOT, "notebooks_src"); D = os.path.join(ROOT, "dq_data")
wh = tempfile.mkdtemp(prefix="dq_wh_")
spark = (SparkSession.builder.master("local[4]").config("spark.sql.warehouse.dir", wh).config("spark.sql.shuffle.partitions", "8")
         .config("spark.ui.enabled", "false").getOrCreate()); spark.sparkContext.setLogLevel("ERROR")
ns = {"spark": spark, "FILES_DIR": D, "TABLE_FORMAT": "parquet", "display": lambda *a, **k: None}
def run(n): exec(compile(open(os.path.join(SRC, n)).read().replace("#@RUN nb_dq_lib", ""), n, "exec"), ns)
run("nb_dq_lib.py"); run("nb_dq_setup.py"); run("nb_dq_backfill.py")

eng = spark.table("dq_result").join(spark.table("dq_run").select("run_id", "run_date").withColumnRenamed("run_date", "rd"), "run_id") \
    .groupBy("dataset_id", "rule_id").sum("records_failed").toPandas().set_index(["dataset_id", "rule_id"])["sum(records_failed)"].to_dict()

rd = lambda f: pd.read_csv(f"{D}/source/{f}.csv", dtype=str, keep_default_na=True)
b, s, g, c, ref = rd("bronze_sales_orders"), rd("silver_sales_orders"), rd("fact_sales"), rd("dim_customer"), rd("ref_country")
cust_ids, countries = set(c.customer_id), set(ref.country_code)
num = lambda x: pd.to_numeric(x)
exp = {}
def per_day_dups(df, subset): return int(sum(g.duplicated(subset=subset, keep=False).sum() for _, g in df.groupby("load_date")))
exp[("bronze.sales_orders", "R-BRZ-001")] = int(b.order_id.isna().sum())
exp[("bronze.sales_orders", "R-BRZ-002")] = per_day_dups(b, [x for x in b.columns])
exp[("silver.sales_orders", "R-SLV-001")] = int(s.order_id.isna().sum())
exp[("silver.sales_orders", "R-SLV-002")] = int(s.customer_id.isna().sum())
exp[("silver.sales_orders", "R-SLV-003")] = per_day_dups(s, ["order_id"])
exp[("silver.sales_orders", "R-SLV-004")] = int((s.customer_id.notna() & ~s.customer_id.isin(cust_ids)).sum())
exp[("silver.sales_orders", "R-SLV-006")] = int((num(s.amount) < 0.01).sum())
exp[("silver.sales_orders", "R-SLV-008")] = int((~s.status.isin(["Open", "Closed", "Cancelled"])).sum())
exp[("silver.sales_orders", "R-SLV-009")] = int((~s.country_code.isin(countries)).sum())
exp[("silver.sales_orders", "R-SLV-010")] = int((pd.to_datetime(s.ship_date) < pd.to_datetime(s.order_date)).sum())
exp[("silver.sales_orders", "R-SLV-011")] = int((num(s.discount_pct) > 30).sum())
exp[("gold.fact_sales", "R-GLD-004")] = int((~g.customer_key.isin(cust_ids)).sum())
exp[("gold.fact_sales", "R-GLD-005")] = int((num(g.gross_amount) < 0.01).sum())
exp[("gold.fact_sales", "R-GLD-006")] = int((num(g.net_amount) > num(g.gross_amount)).sum())
exp[("gold.dim_customer", "R-CUS-003")] = int((c.customer_name.isna() | (c.customer_name.str.strip() == "")).sum())
for rid, col, rx in [("R-CUS-004", "email", r"^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$"), ("R-CUS-005", "phone", r"^\+[0-9]{11,13}$"),
                     ("R-CUS-006", "pan", r"^[A-Z]{5}[0-9]{4}[A-Z]$"), ("R-CUS-007", "gstin", r"^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$"),
                     ("R-CUS-008", "pin_code", r"^[1-9][0-9]{5}$")]:
    exp[("gold.dim_customer", rid)] = int((c[col].notna() & ~c[col].fillna("").str.match(rx)).sum())
exp[("gold.dim_customer", "R-CUS-009")] = int((~c.country_code.isin(countries)).sum())
exp[("gold.dim_customer", "R-CUS-011")] = int((pd.to_datetime(c.created_date) > pd.Timestamp("2026-11-23")).sum())

bad = 0
print(f"{'dataset':22s}{'rule':11s}{'engine':>8s}{'pandas':>8s}")
for k, v in sorted(exp.items()):
    e = int(eng.get(k, -1)); ok = e == v; bad += (not ok)
    print(f"{k[0]:22s}{k[1]:11s}{e:8d}{v:8d}  {'OK' if ok else '<<< MISMATCH'}")
print("\nALL MATCH" if not bad else f"\n{bad} MISMATCHES")

print("\nIncident days -> run status per dataset (expected Failed on 11-13, 11-17; Warning on 11-20):")
sd = spark.table("dq_score_daily").toPandas()
print(sd[sd.run_date.astype(str).isin(["2026-11-13", "2026-11-17", "2026-11-20", "2026-11-22"])][["run_date", "dataset_id", "status", "dq_score", "rating", "critical_failed_rules"]].sort_values(["run_date", "dataset_id"]).to_string(index=False))
print("\nTable-level metrics on incident days:")
r = spark.table("dq_result").join(spark.table("dq_run").select("run_id", "load_filter"), "run_id").filter("check_type in ('volume_change','recon_count','recon_sum','anomaly_zscore','freshness','schema_drift')") \
    .filter("load_filter like '%11-13%' or load_filter like '%11-17%' or load_filter like '%11-20%'").select("dataset_id", "load_filter", "rule_id", "check_type", "metric_value", "status").orderBy("load_filter", "dataset_id", "rule_id").toPandas()
print(r[r.status != "Pass"].to_string(index=False))
q = spark.table("dq_quarantine").filter("dataset_id='gold.dim_customer' and rule_id='R-CUS-004'").select("record_key", "record_json").limit(1).collect()[0]
print("\nPII masking sample (quarantine record_json):", q["record_json"][:260])
print("\nPassing rules count by status:", spark.table("dq_result").groupBy("status").count().toPandas().values.tolist())
shutil.rmtree(wh, ignore_errors=True)
