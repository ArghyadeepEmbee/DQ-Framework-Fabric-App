source_folder = "Files/raw/sales"     # parameter: where the CSV files are, in lh_sales
# %%
# nb_sales_01_csv_to_bronze - raw sales CSV files -> lh_sales.bronze.<table>
# Bronze keeps the data exactly as received: every column as text, nothing cleaned or dropped, plus two lineage
# columns (_source_file, _ingested_at). Re-running replaces the Bronze tables with the current files.
import json
from pyspark.sql import functions as F

TABLES = ["geography_master", "customer_master", "product_master", "fact_online_sales", "fact_offline_sales"]
spark.sql("CREATE SCHEMA IF NOT EXISTS bronze")
summary = {}
for t in TABLES:
    df = (spark.read.option("header", True).option("inferSchema", False).option("quote", '"').option("escape", '"')
          .csv(f"{source_folder}/{t}.csv")
          .withColumn("_source_file", F.lit(f"{t}.csv"))
          .withColumn("_ingested_at", F.current_timestamp()))
    df.write.format("delta").mode("overwrite").option("overwriteSchema", "true").saveAsTable(f"bronze.{t}")
    summary[f"bronze.{t}"] = spark.table(f"bronze.{t}").count()
    print(f"bronze.{t}: {summary[f'bronze.{t}']} rows")
notebookutils.notebook.exit(json.dumps(summary))
