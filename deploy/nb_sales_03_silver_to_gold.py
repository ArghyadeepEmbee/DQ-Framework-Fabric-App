# nb_sales_03_silver_to_gold - lh_sales.silver.<table> -> lh_sales.gold (business-ready star schema)
#   gold.dim_geography, gold.dim_customer, gold.dim_product      one row per member, with a surrogate key
#   gold.fact_sales                                               online + offline sales in one fact (sales_channel)
#   gold.agg_sales_daily                                          sales per day, channel, region and category
# Gold only takes rows a report can trust: quantity above 0, a known product, a price that is not negative, a date not in the future.
# A sale without a customer (walk-in store sale) gets customer_key 0. Rows held back are counted in the output.
import json
from pyspark.sql import functions as F, Window

spark.sql("CREATE SCHEMA IF NOT EXISTS gold")
def save(df, name):
    df.write.format("delta").mode("overwrite").option("overwriteSchema", "true").saveAsTable(f"gold.{name}")
    n = spark.table(f"gold.{name}").count(); print(f"gold.{name}: {n} rows"); return n
def keyed(df, key_name, order_col):
    return df.withColumn(key_name, F.row_number().over(Window.orderBy(order_col)).cast("int"))

summary = {}
# ---------------------------------------------------------------- dimensions
geo = keyed(spark.table("silver.geography_master"), "geography_key", "geography_id") \
    .select("geography_key", "geography_id", "city", "state", "state_code", "region", "country", "pin_code")
summary["dim_geography"] = save(geo, "dim_geography")
geo = spark.table("gold.dim_geography")

cust = spark.table("silver.customer_master").alias("c").join(geo.alias("g"), F.col("c.geography_id") == F.col("g.geography_id"), "left")
cust = keyed(cust, "customer_key", "c.customer_id").select(
    "customer_key", "c.customer_id", "c.customer_name", "c.email", "c.phone", "c.gender", "c.date_of_birth", "c.segment", "c.registration_date",
    "c.is_active", F.col("c.geography_id"), F.coalesce("g.city", F.lit("Unknown")).alias("city"), F.coalesce("g.state", F.lit("Unknown")).alias("state"),
    F.coalesce("g.region", F.lit("Unknown")).alias("region"))
walk_in = spark.createDataFrame([(0, "WALK-IN", "Walk-in customer")], "customer_key int, customer_id string, customer_name string")
cust = cust.unionByName(walk_in, allowMissingColumns=True)
summary["dim_customer"] = save(cust, "dim_customer")
cust = spark.table("gold.dim_customer")

prod = spark.table("silver.product_master").where(F.col("unit_price") >= 0)
prod = keyed(prod, "product_key", "product_id").select(
    "product_key", "product_id", "product_name", "category", F.coalesce("sub_category", F.lit("Unclassified")).alias("sub_category"), "brand",
    "unit_price", "cost_price", "gst_pct", "launch_date", "is_active",
    F.round((F.col("unit_price") - F.col("cost_price")) / F.col("unit_price") * 100, 2).alias("margin_pct"))
summary["dim_product"] = save(prod, "dim_product")
prod = spark.table("gold.dim_product")

# ---------------------------------------------------------------- fact
online = spark.table("silver.fact_online_sales").select(
    F.col("order_id").alias("transaction_id"), F.lit("Online").alias("sales_channel"), F.col("order_date").alias("transaction_date"),
    "customer_id", "product_id", F.col("ship_geography_id").alias("geography_id"), F.lit(None).cast("string").alias("store_code"),
    F.col("channel").alias("sub_channel"), "quantity", "unit_price", "discount_pct", "gross_amount", "net_amount", "payment_mode",
    "delivery_status", "load_date", "load_ts")
offline = spark.table("silver.fact_offline_sales").select(
    F.col("invoice_id").alias("transaction_id"), F.lit("Offline").alias("sales_channel"), F.col("invoice_date").alias("transaction_date"),
    "customer_id", "product_id", "geography_id", "store_code", F.lit("Store").alias("sub_channel"), "quantity", "unit_price", "discount_pct",
    "gross_amount", "net_amount", "payment_mode", F.lit("Delivered").alias("delivery_status"), "load_date", "load_ts")
sales = online.unionByName(offline)
n_silver = sales.count()
f = (sales.alias("s")
     .join(prod.alias("p"), F.col("s.product_id") == F.col("p.product_id"), "inner")                     # known products only
     .join(cust.alias("c"), F.coalesce(F.col("s.customer_id"), F.lit("WALK-IN")) == F.col("c.customer_id"), "left")
     .join(geo.alias("g"), F.col("s.geography_id") == F.col("g.geography_id"), "left")
     .where((F.col("s.quantity") > 0) & (F.col("s.transaction_date") <= F.current_date())))            # no sales dated in the future
f = keyed(f, "sales_key", "s.transaction_id").select(
    "sales_key", "s.transaction_id", "s.sales_channel", "s.sub_channel", "s.transaction_date",
    F.coalesce("c.customer_key", F.lit(0)).alias("customer_key"), "p.product_key", F.coalesce("g.geography_key", F.lit(-1)).alias("geography_key"),
    "s.customer_id", "s.product_id", "s.geography_id", "s.store_code", "s.quantity", "s.unit_price", "s.discount_pct", "s.gross_amount", "s.net_amount",
    F.round(F.col("s.quantity") * F.col("p.cost_price"), 2).cast("decimal(14,2)").alias("cost_amount"),
    F.round(F.col("s.net_amount") - F.col("s.quantity") * F.col("p.cost_price"), 2).cast("decimal(14,2)").alias("margin_amount"),
    "s.payment_mode", "s.delivery_status", "s.load_date", "s.load_ts")
summary["fact_sales"] = save(f, "fact_sales")
summary["fact_sales_held_back"] = n_silver - summary["fact_sales"]
print(f"fact_sales: {n_silver} silver sales -> {summary['fact_sales']} in Gold ({summary['fact_sales_held_back']} held back: unknown product, quantity <= 0 or a future date)")

# ---------------------------------------------------------------- daily summary
fs = spark.table("gold.fact_sales").alias("f")
agg = (fs.join(geo.alias("g"), "geography_key", "left").join(prod.alias("p"), "product_key", "left")
       .groupBy(F.col("f.transaction_date").alias("sales_date"), "f.sales_channel", F.coalesce("g.region", F.lit("Unknown")).alias("region"), "p.category")
       .agg(F.countDistinct("f.transaction_id").alias("transactions"), F.sum("f.quantity").alias("quantity"),
            F.sum("f.gross_amount").alias("gross_amount"), F.sum("f.net_amount").alias("net_amount"), F.sum("f.margin_amount").alias("margin_amount")))
summary["agg_sales_daily"] = save(agg, "agg_sales_daily")
notebookutils.notebook.exit(json.dumps(summary))
