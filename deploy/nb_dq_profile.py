dataset_id = ""        # parameter: the dataset name, e.g. lh_sales.orders_incoming (the DQ app passes it)
workspace_id = ""      # parameter (optional): where the table lives. Empty = look the dataset up in dq_dataset.
lakehouse_id = ""
schema_name = "dbo"
table_name = ""
# %%
# nb_dq_profile - profiles one table into lh_dq.dq_profile (one row per column): null %, distinct count, min, max, top values.
# The DQ app runs it while onboarding, BEFORE the dataset is registered, so it reads the table straight from its OneLake
# location (workspace_id / lakehouse_id / schema_name / table_name). Without a location it uses the dq_dataset registration.
# Fast: every column's counts come from ONE pass over the table; top values only for low-cardinality columns. Read-only on the table.
import json, datetime as dt
from pyspark.sql import functions as F

if not dataset_id: raise ValueError("dataset_id is required")
if workspace_id and lakehouse_id and table_name:
    path = f"abfss://{workspace_id}@onelake.dfs.fabric.microsoft.com/{lakehouse_id}/Tables/{schema_name or 'dbo'}/{table_name}"
else:
    r = spark.table("dq_dataset").where(F.col("dataset_id") == dataset_id).collect()
    if not r: raise ValueError(f"{dataset_id} is not registered and no table location was given")
    r = r[0].asDict()
    if r.get("workspace_id") and r.get("lakehouse_id"):
        path = f"abfss://{r['workspace_id']}@onelake.dfs.fabric.microsoft.com/{r['lakehouse_id']}/Tables/{r['schema_name'] or 'dbo'}/{r['table_name']}"
    else:
        path = None; tname = r["table_name"] if (r["schema_name"] or "dbo") == "dbo" else f"{r['schema_name']}.{r['table_name']}"
df = spark.read.format("delta").load(path) if path else spark.table(tname)

ATOMIC = ("string", "int", "bigint", "smallint", "tinyint", "double", "float", "boolean", "date", "timestamp", "timestamp_ntz")
def atomic(t): return t in ATOMIC or t.startswith("decimal")
cols = df.dtypes
aggs = [F.count(F.lit(1)).alias("__rows")]
for i, (name, typ) in enumerate(cols):
    c = F.col(f"`{name}`")
    v = c if atomic(typ) else F.to_json(c)            # arrays / structs / maps: compare their JSON text
    aggs += [F.sum(c.isNull().cast("int")).alias(f"n{i}"), F.approx_count_distinct(v).alias(f"d{i}"),
             F.min(v).cast("string").alias(f"lo{i}"), F.max(v).cast("string").alias(f"hi{i}")]
a = df.agg(*aggs).first().asDict()                    # one pass for every column
n = a["__rows"] or 0
# approximate distinct counts are off by a few %: for columns that look like keys (>= 90% distinct) count exactly,
# so a truly unique column shows distinct = rows and the app can suggest it as the primary key
keyish = [i for i, (name, typ) in enumerate(cols) if n and atomic(typ) and (a[f"d{i}"] or 0) >= 0.9 * n]
if keyish:
    exact = df.agg(*[F.countDistinct(F.col(f"`{cols[i][0]}`")).alias(f"d{i}") for i in keyish]).first().asDict()
    for i in keyish: a[f"d{i}"] = exact[f"d{i}"]                                  # like approx_count_distinct, nulls are not counted

TOP_N, MAX_DISTINCT_FOR_TOP = 5, 50                   # top values are what the app pre-fills "Allowed values" with
now = dt.datetime.now()
rows = []
for i, (name, typ) in enumerate(cols):
    nulls, distinct = int(a[f"n{i}"] or 0), int(a[f"d{i}"] or 0)
    top = []
    if n and atomic(typ) and 0 < distinct <= MAX_DISTINCT_FOR_TOP:
        top = [(str(x[0]), x[1]) for x in df.groupBy(F.col(f"`{name}`")).count().orderBy(F.col("count").desc()).limit(TOP_N).collect()]
    rows.append((dataset_id, name, typ, n, nulls, round(nulls / n * 100, 2) if n else 0.0, distinct,
                 a[f"lo{i}"], a[f"hi{i}"], json.dumps(top), "[]", now))

SCHEMA = ("dataset_id string, column_name string, data_type string, row_count bigint, null_count bigint, null_pct double, "
          "distinct_count bigint, min_value string, max_value string, top_values string, top_patterns string, profiled_at timestamp")
spark.createDataFrame(rows, SCHEMA).write.format("delta").mode("append").saveAsTable("dq_profile")

# housekeeping: profiles of onboardings that were never finished (dataset not registered) are removed after a day
from delta.tables import DeltaTable
registered = [r.dataset_id for r in spark.table("dq_dataset").select("dataset_id").collect()] + [dataset_id]
stale = ~F.col("dataset_id").isin(registered) & (F.col("profiled_at") < F.expr("current_timestamp() - INTERVAL 1 DAY"))
if spark.table("dq_profile").where(stale).limit(1).count():
    DeltaTable.forName(spark, "dq_profile").delete(stale)
msg = json.dumps({"dataset_id": dataset_id, "rows": n, "columns": len(cols)})
print(msg)
notebookutils.notebook.exit(msg)
