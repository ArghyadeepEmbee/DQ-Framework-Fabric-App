import json
spark.sql("CREATE SCHEMA IF NOT EXISTS backup_v1")
tables = ["bronze_sales_orders","silver_sales_orders","fact_sales","dim_customer","ref_country",
          "dq_dataset","dq_rule","dq_check_catalogue","dq_run","dq_result","dq_quarantine","dq_profile","dq_config_log",
          "dq_score_daily","dq_dimension_daily","dq_rule_coverage"]
counts = {}
for t in tables:
    if not spark.catalog.tableExists(t):
        counts[t] = None; continue
    df = spark.table(t)
    df.write.mode("overwrite").format("delta").saveAsTable(f"backup_v1.{t}")
    counts[t] = {"source": df.count(), "backup": spark.table(f"backup_v1.{t}").count()}
# write the manifest where we can read it back
path = "Files/migration/rowcounts_v1.json"
notebookutils.fs.mkdirs("Files/migration")
notebookutils.fs.put(path, json.dumps(counts, indent=1), True)
notebookutils.notebook.exit("backup done")
