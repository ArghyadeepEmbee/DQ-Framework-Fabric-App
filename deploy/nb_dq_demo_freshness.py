# Demo: makes the freshness (SLA) check visible. Runs in DQ-Dev (default lakehouse lh_dq). Safe to run again; run it just before a demo to make customers "fresh" again.
#  - lh_retail.customers gets load_ts = now            -> fresh, the check PASSES (for the next 24 h)
#  - lh_marketing.leads  gets load_ts = 3 days ago     -> stale, the check FAILS (Critical)
# The two rules carry no hours of their own, so the dataset's "Freshness SLA (hours)" (dq_dataset.sla_hours, 24 for both) is what is checked.
import json
from pyspark.sql import functions as F

def path_of(dataset_id):
    r = spark.table("dq_dataset").where(F.col("dataset_id") == dataset_id).collect()[0]
    return f"abfss://{r['workspace_id']}@onelake.dfs.fabric.microsoft.com/{r['lakehouse_id']}/Tables/{r['schema_name'] or 'dbo'}/{r['table_name']}"

def stamp(dataset_id, ts_expr):
    p = path_of(dataset_id)
    df = spark.read.format("delta").load(p)
    if "load_ts" in df.columns: df = df.drop("load_ts")
    df = df.withColumn("load_ts", ts_expr)
    df.write.format("delta").mode("overwrite").option("overwriteSchema", "true").save(p)

stamp("lh_retail.customers", F.current_timestamp())
stamp("lh_marketing.leads", F.current_timestamp() - F.expr("INTERVAL 3 DAYS"))

NOW = __import__("datetime").datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")
dim = {r.check_type: r.dimension for r in spark.table("dq_check_catalogue").collect()}["freshness"]
rules = [("R-CUS-007", "lh_retail.customers", "Customer data was loaded within the freshness SLA"),
         ("R-LEA-005", "lh_marketing.leads", "Lead data was loaded within the freshness SLA")]
spark.sql("DELETE FROM dq_rule WHERE rule_id IN ('R-CUS-007', 'R-LEA-005')")
target = spark.table("dq_rule")
rows = [{"rule_id": rid, "dataset_id": ds, "column_name": "load_ts", "dimension": dim, "check_type": "freshness", "params_json": "{}", "threshold_pct": "100",
         "severity": "Critical", "weight": "3", "is_active": "true", "description": desc, "version": "1", "modified_by": "demo_seed", "modified_at": NOW}
        for rid, ds, desc in rules]
cols = [f.name for f in target.schema]
src = spark.createDataFrame([tuple(r.get(c) for c in cols) for r in rows], schema=", ".join(f"{c} string" for c in cols))
src.select(*[F.col(f.name).cast(f.dataType) for f in target.schema]).write.mode("append").insertInto("dq_rule")
print("done")
