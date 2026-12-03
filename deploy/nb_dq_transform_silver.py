load_date = ""   # parameter: the load date to promote, e.g. 2026-11-14 (the pipeline passes it in)
# %%
from pyspark.sql import functions as F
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

# Bronze -> Silver for ONE load date: drop rows without an order id, drop exact duplicate rows (ingest retries), stamp load_ts + 1 hour.
bronze = rd("bronze.sales_orders").where(F.col("load_date") == F.lit(load_date).cast("date"))
n_in = bronze.count()
if n_in == 0:
    raise ValueError(f"No Bronze rows for load_date {load_date}; nothing to transform")

silver = (bronze.where(F.col("order_id").isNotNull()).dropDuplicates()
                .withColumn("load_ts", F.col("load_ts") + F.expr("INTERVAL 1 HOUR")))
SILVER = path_of("silver.sales_orders")
target = spark.read.format("delta").load(SILVER)
silver = silver.select(*[F.col(f.name).cast(f.dataType) for f in target.schema])
n_out = silver.count()

# replace only this load date; every other day is untouched, so re-running is safe
DeltaTable.forPath(spark, SILVER).delete(f"load_date = '{load_date}'")
silver.write.mode("append").format("delta").save(SILVER)

msg = f"{load_date}: bronze {n_in} rows -> silver {n_out} rows ({n_in - n_out} rejected: null order id or exact duplicate)"
print(msg)
notebookutils.notebook.exit(msg)
