load_date = ""   # parameter: the load date to publish, e.g. 2026-11-14 (the pipeline passes it in)
# %%
from pyspark.sql import functions as F, Window
from delta.tables import DeltaTable

def path_of(dataset_id):
    """OneLake path of a registered dataset. The registry (dq_dataset) says which workspace / lakehouse / schema / table it is."""
    r = spark.table("dq_dataset").where(F.col("dataset_id") == dataset_id).collect()
    if not r: raise ValueError(f"dataset not registered: {dataset_id}")
    r = r[0]
    if not (r["workspace_id"] and r["lakehouse_id"]): raise ValueError(f"{dataset_id} has no workspace_id / lakehouse_id in dq_dataset")
    return f"abfss://{r['workspace_id']}@onelake.dfs.fabric.microsoft.com/{r['lakehouse_id']}/Tables/{r['schema_name'] or 'dbo'}/{r['table_name']}"

def rd(dataset_id): return spark.read.format("delta").load(path_of(dataset_id))
if not load_date:
    raise ValueError("load_date is required")

# validated -> sales_report for ONE load date: drop rows without a customer, keep one row per order id (the earliest load),
# add a surrogate sales_key and net_amount, stamp load_ts + 1 hour.
validated = rd("lh_sales.orders_validated").where(F.col("load_date") == F.lit(load_date).cast("date"))
n_in = validated.count()
if n_in == 0:
    raise ValueError(f"No Validated rows for load_date {load_date}; nothing to publish")

g = (validated.where(F.col("customer_id").isNotNull())
           .withColumn("rn", F.row_number().over(Window.partitionBy("order_id").orderBy("load_ts"))).where("rn = 1"))

# replace only this load date, then continue the surrogate key after the highest remaining key
FACT = path_of("lh_sales.sales_report")
DeltaTable.forPath(spark, FACT).delete(f"load_date = '{load_date}'")
base = spark.read.format("delta").load(FACT).agg(F.max("sales_key")).collect()[0][0] or 0
fact = g.select(
    (F.lit(base) + F.row_number().over(Window.orderBy("order_id"))).alias("sales_key"),
    "order_id", F.col("customer_id").alias("customer_key"), "order_date",
    F.col("amount").alias("gross_amount"),
    F.round(F.col("amount") * (1 - F.col("discount_pct") / 100), 2).alias("net_amount"),
    "quantity", "country_code", "load_date",
    (F.col("load_ts") + F.expr("INTERVAL 1 HOUR")).alias("load_ts"))
target = spark.read.format("delta").load(FACT)
fact = fact.select(*[F.col(f.name).cast(f.dataType) for f in target.schema])
n_out = fact.count()
fact.write.mode("append").format("delta").save(FACT)

msg = f"{load_date}: validated {n_in} rows -> sales_report {n_out} rows ({n_in - n_out} held back: no customer or duplicate order id)"
print(msg)
notebookutils.notebook.exit(msg)
