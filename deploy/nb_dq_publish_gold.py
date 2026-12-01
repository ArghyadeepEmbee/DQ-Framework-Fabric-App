load_date = ""   # parameter: the load date to publish, e.g. 2026-11-14 (the pipeline passes it in)
# %%
from pyspark.sql import functions as F, Window
from delta.tables import DeltaTable

if not load_date:
    raise ValueError("load_date is required")

# Silver -> Gold fact_sales for ONE load date: drop rows without a customer, keep one row per order id (the earliest load),
# add a surrogate sales_key and net_amount, stamp load_ts + 1 hour.
silver = spark.table("silver_sales_orders").where(F.col("load_date") == F.lit(load_date).cast("date"))
n_in = silver.count()
if n_in == 0:
    raise ValueError(f"No Silver rows for load_date {load_date}; nothing to publish")

g = (silver.where(F.col("customer_id").isNotNull())
           .withColumn("rn", F.row_number().over(Window.partitionBy("order_id").orderBy("load_ts"))).where("rn = 1"))

# replace only this load date, then continue the surrogate key after the highest remaining key
DeltaTable.forName(spark, "fact_sales").delete(f"load_date = '{load_date}'")
base = spark.table("fact_sales").agg(F.max("sales_key")).collect()[0][0] or 0
fact = g.select(
    (F.lit(base) + F.row_number().over(Window.orderBy("order_id"))).alias("sales_key"),
    "order_id", F.col("customer_id").alias("customer_key"), "order_date",
    F.col("amount").alias("gross_amount"),
    F.round(F.col("amount") * (1 - F.col("discount_pct") / 100), 2).alias("net_amount"),
    "quantity", "country_code", "load_date",
    (F.col("load_ts") + F.expr("INTERVAL 1 HOUR")).alias("load_ts"))
target = spark.table("fact_sales")
fact = fact.select(*[F.col(f.name).cast(f.dataType) for f in target.schema])
n_out = fact.count()
fact.write.mode("append").insertInto("fact_sales")

msg = f"{load_date}: silver {n_in} rows -> gold fact_sales {n_out} rows ({n_in - n_out} held back: no customer or duplicate order id)"
print(msg)
notebookutils.notebook.exit(msg)
