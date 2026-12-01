load_date = ""   # parameter: the load date to promote, e.g. 2026-11-14 (the pipeline passes it in)
# %%
from pyspark.sql import functions as F
from delta.tables import DeltaTable

if not load_date:
    raise ValueError("load_date is required")

# Bronze -> Silver for ONE load date: drop rows without an order id, drop exact duplicate rows (ingest retries), stamp load_ts + 1 hour.
bronze = spark.table("bronze_sales_orders").where(F.col("load_date") == F.lit(load_date).cast("date"))
n_in = bronze.count()
if n_in == 0:
    raise ValueError(f"No Bronze rows for load_date {load_date}; nothing to transform")

silver = (bronze.where(F.col("order_id").isNotNull()).dropDuplicates()
                .withColumn("load_ts", F.col("load_ts") + F.expr("INTERVAL 1 HOUR")))
target = spark.table("silver_sales_orders")
silver = silver.select(*[F.col(f.name).cast(f.dataType) for f in target.schema])
n_out = silver.count()

# replace only this load date; every other day is untouched, so re-running is safe
DeltaTable.forName(spark, "silver_sales_orders").delete(f"load_date = '{load_date}'")
silver.write.mode("append").insertInto("silver_sales_orders")

msg = f"{load_date}: bronze {n_in} rows -> silver {n_out} rows ({n_in - n_out} rejected: null order id or exact duplicate)"
print(msg)
notebookutils.notebook.exit(msg)
