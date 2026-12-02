# v3 revamp, step 1: copy every dq_* framework table to Files/backup_v3/<table> (parquet) before anything is reset.
# Restore with: spark.read.parquet("Files/backup_v3/<t>").write.mode("overwrite").format("delta").saveAsTable("<t>")
import json
tables = ["dq_dataset", "dq_rule", "dq_check_catalogue", "dq_run", "dq_result", "dq_quarantine", "dq_profile", "dq_config_log",
          "dq_score_daily", "dq_dimension_daily", "dq_rule_coverage"]
counts = {}
for t in tables:
    if not spark.catalog.tableExists(t):
        counts[t] = None
        continue
    df = spark.table(t)
    df.write.mode("overwrite").parquet(f"Files/backup_v3/{t}")
    counts[t] = {"source": df.count(), "backup": spark.read.parquet(f"Files/backup_v3/{t}").count()}
notebookutils.fs.put("Files/backup_v3/_counts.json", json.dumps(counts, indent=1), True)
