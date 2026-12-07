# nb_sales_02_bronze_to_silver - lh_sales.bronze.<table> -> lh_sales.silver.<table>
# Silver = cleaned and conformed: proper data types, trimmed and standardised text (case, phone digits), rows without a
# key removed, exact and key duplicates removed (the newest load wins). Values that are wrong but present (a bad email,
# a negative price, an unknown product) are KEPT, so the Silver DQ rules can find and quarantine them.
import json
from pyspark.sql import functions as F, Window

spark.sql("CREATE SCHEMA IF NOT EXISTS silver")

def clean_text(c):        # trim, collapse inner spaces, empty -> null
    v = F.regexp_replace(F.trim(F.col(c)), r"\s+", " ")
    return F.when(v == "", None).otherwise(v)

def latest_per_key(df, key, order_col):
    w = Window.partitionBy(key).orderBy(F.col(order_col).desc_nulls_last(), F.col("_ingested_at").desc())
    return df.where(F.col(key).isNotNull()).withColumn("_rn", F.row_number().over(w)).where("_rn = 1").drop("_rn")

def save(df, name):
    df = df.withColumn("_silver_loaded_at", F.current_timestamp())
    df.write.format("delta").mode("overwrite").option("overwriteSchema", "true").saveAsTable(f"silver.{name}")
    n_in, n_out = spark.table(f"bronze.{name}").count(), spark.table(f"silver.{name}").count()
    print(f"silver.{name}: {n_in} bronze rows -> {n_out} silver rows ({n_in - n_out} removed: no key or duplicate)")
    return {"bronze": n_in, "silver": n_out}

summary = {}
# ---------------------------------------------------------------- geography
g = spark.table("bronze.geography_master").dropDuplicates([c for c in spark.table("bronze.geography_master").columns if not c.startswith("_")])
g = g.select(
    F.upper(clean_text("geography_id")).alias("geography_id"), F.initcap(clean_text("city")).alias("city"), clean_text("state").alias("state"),
    F.upper(clean_text("state_code")).alias("state_code"), clean_text("region").alias("region"), clean_text("country").alias("country"),
    clean_text("pin_code").alias("pin_code"), F.to_timestamp("load_ts").alias("load_ts"), "_ingested_at")
summary["geography_master"] = save(latest_per_key(g, "geography_id", "load_ts"), "geography_master")

# ---------------------------------------------------------------- customers
c = spark.table("bronze.customer_master")
c = c.dropDuplicates([x for x in c.columns if not x.startswith("_")])
digits = F.regexp_replace(F.col("phone"), r"[^0-9]", "")
c = c.select(
    F.upper(clean_text("customer_id")).alias("customer_id"), F.initcap(clean_text("customer_name")).alias("customer_name"),
    F.lower(clean_text("email")).alias("email"),
    F.when((F.length(digits) == 12) & digits.startswith("91"), F.substring(digits, 3, 10)).otherwise(F.when(digits == "", None).otherwise(digits)).alias("phone"),
    F.upper(clean_text("pan")).alias("pan"), F.regexp_replace(F.col("aadhaar"), r"[^0-9]", "").alias("aadhaar"),
    F.upper(clean_text("gender")).alias("gender"), F.to_date("date_of_birth").alias("date_of_birth"),
    F.upper(clean_text("geography_id")).alias("geography_id"), F.initcap(clean_text("segment")).alias("segment"),
    F.to_date("registration_date").alias("registration_date"), (F.lower(F.trim("is_active")) == "true").alias("is_active"),
    F.to_timestamp("load_ts").alias("load_ts"), "_ingested_at")
c = c.withColumn("aadhaar", F.when(F.col("aadhaar") == "", None).otherwise(F.col("aadhaar")))
summary["customer_master"] = save(latest_per_key(c, "customer_id", "load_ts"), "customer_master")

# ---------------------------------------------------------------- products
p = spark.table("bronze.product_master")
p = p.dropDuplicates([x for x in p.columns if not x.startswith("_")])
p = p.select(
    F.upper(clean_text("product_id")).alias("product_id"), clean_text("product_name").alias("product_name"),
    F.initcap(F.lower(clean_text("category"))).alias("category"), clean_text("sub_category").alias("sub_category"), clean_text("brand").alias("brand"),
    F.col("unit_price").cast("decimal(12,2)").alias("unit_price"), F.col("cost_price").cast("decimal(12,2)").alias("cost_price"),
    F.col("gst_pct").cast("int").alias("gst_pct"), F.to_date("launch_date").alias("launch_date"),
    (F.lower(F.trim("is_active")) == "true").alias("is_active"), F.to_timestamp("load_ts").alias("load_ts"), "_ingested_at")
p = p.withColumn("category", F.regexp_replace("category", "(?i) & kitchen", " & Kitchen"))
summary["product_master"] = save(latest_per_key(p, "product_id", "load_ts"), "product_master")

# ---------------------------------------------------------------- online sales
o = spark.table("bronze.fact_online_sales")
o = o.dropDuplicates([x for x in o.columns if not x.startswith("_")])              # ingest retries
o = o.select(
    F.upper(clean_text("order_id")).alias("order_id"), F.to_date("order_date").alias("order_date"), F.upper(clean_text("customer_id")).alias("customer_id"),
    F.upper(clean_text("product_id")).alias("product_id"), F.col("quantity").cast("int").alias("quantity"),
    F.col("unit_price").cast("decimal(12,2)").alias("unit_price"), F.col("discount_pct").cast("int").alias("discount_pct"),
    F.col("gross_amount").cast("decimal(14,2)").alias("gross_amount"), F.col("net_amount").cast("decimal(14,2)").alias("net_amount"),
    clean_text("payment_mode").alias("payment_mode"), clean_text("channel").alias("channel"), F.to_date("ship_date").alias("ship_date"),
    clean_text("delivery_status").alias("delivery_status"), F.upper(clean_text("ship_geography_id")).alias("ship_geography_id"),
    F.to_date("load_date").alias("load_date"), F.to_timestamp("load_ts").alias("load_ts"), "_ingested_at")
summary["fact_online_sales"] = save(latest_per_key(o, "order_id", "load_ts"), "fact_online_sales")

# ---------------------------------------------------------------- offline sales
s = spark.table("bronze.fact_offline_sales")
s = s.dropDuplicates([x for x in s.columns if not x.startswith("_")])
s = s.select(
    F.upper(clean_text("invoice_id")).alias("invoice_id"), F.to_date("invoice_date").alias("invoice_date"), F.upper(clean_text("store_code")).alias("store_code"),
    F.upper(clean_text("geography_id")).alias("geography_id"), F.upper(clean_text("customer_id")).alias("customer_id"),
    F.upper(clean_text("product_id")).alias("product_id"), F.col("quantity").cast("int").alias("quantity"),
    F.col("unit_price").cast("decimal(12,2)").alias("unit_price"), F.col("discount_pct").cast("int").alias("discount_pct"),
    F.col("gross_amount").cast("decimal(14,2)").alias("gross_amount"), F.col("net_amount").cast("decimal(14,2)").alias("net_amount"),
    clean_text("payment_mode").alias("payment_mode"), F.upper(clean_text("salesperson_id")).alias("salesperson_id"),
    F.to_date("load_date").alias("load_date"), F.to_timestamp("load_ts").alias("load_ts"), "_ingested_at")
summary["fact_offline_sales"] = save(latest_per_key(s, "invoice_id", "load_ts"), "fact_offline_sales")

notebookutils.notebook.exit(json.dumps(summary))
