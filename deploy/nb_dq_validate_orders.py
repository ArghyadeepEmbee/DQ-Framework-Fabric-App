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

# incoming -> validated for ONE load date: drop rows without an order id, drop exact duplicate rows (ingest retries), stamp load_ts + 1 hour.
incoming = rd("lh_sales.orders_incoming").where(F.col("load_date") == F.lit(load_date).cast("date"))
n_in = incoming.count()
if n_in == 0:
    raise ValueError(f"No Incoming rows for load_date {load_date}; nothing to transform")

validated = (incoming.where(F.col("order_id").isNotNull()).dropDuplicates()
                .withColumn("load_ts", F.col("load_ts") + F.expr("INTERVAL 1 HOUR")))
VALIDATED = path_of("lh_sales.orders_validated")
target = spark.read.format("delta").load(VALIDATED)
validated = validated.select(*[F.col(f.name).cast(f.dataType) for f in target.schema])
n_out = validated.count()

# replace only this load date; every other day is untouched, so re-running is safe
DeltaTable.forPath(spark, VALIDATED).delete(f"load_date = '{load_date}'")
validated.write.mode("append").format("delta").save(VALIDATED)

msg = f"{load_date}: incoming {n_in} rows -> validated {n_out} rows ({n_in - n_out} rejected: null order id or exact duplicate)"
print(msg)
notebookutils.notebook.exit(msg)
