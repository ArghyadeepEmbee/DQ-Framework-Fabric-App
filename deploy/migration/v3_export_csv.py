# Turns the parquet backup (Files/backup_v3/<table>) into one CSV per table (Files/backup_v3/csv/<table>.csv) so it can be downloaded
# out of Fabric: config tables go into the GitHub repo, history tables to a local folder.
import csv, io
tables = ["dq_dataset", "dq_rule", "dq_check_catalogue", "dq_run", "dq_result", "dq_quarantine", "dq_profile", "dq_config_log",
          "dq_score_daily", "dq_dimension_daily", "dq_rule_coverage"]
for t in tables:
    df = spark.read.parquet(f"Files/backup_v3/{t}")
    buf = io.StringIO()
    w = csv.writer(buf, quoting=csv.QUOTE_MINIMAL, lineterminator="\n")
    w.writerow(df.columns)
    for r in df.collect():
        w.writerow(["" if v is None else v for v in r])
    notebookutils.fs.put(f"Files/backup_v3/csv/{t}.csv", buf.getvalue(), True)
