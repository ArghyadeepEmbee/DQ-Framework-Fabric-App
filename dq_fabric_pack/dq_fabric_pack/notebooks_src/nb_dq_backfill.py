# %% CELL PARAMETERS
days_back = 14                 # how many load dates to replay (oldest -> newest)
run_hour = 9                   # simulated check time on each load date (freshness is measured against this)
clear_history = "true"         # "true": empty dq_run / dq_result / dq_quarantine first so reruns do not duplicate

# %% CELL
#@RUN nb_dq_lib

# %% CELL
# Replays the DQ engine for every load date so the dashboard has a 14-day trend. In production the pipeline does this once per load.
from pyspark.sql import functions as F
if str(clear_history).lower() == "true":
    for t in ("dq_run", "dq_result", "dq_quarantine"):
        save_table(empty_df(t), t, "overwrite")

datasets = [r.asDict() for r in spark.table("dq_dataset").filter("is_active").orderBy("dataset_id").collect()]
incremental = [d for d in datasets if d["load_date_column"]]
all_dates = sorted({r[0] for d in incremental for r in spark.table(table_ref(d)).select(d["load_date_column"]).distinct().collect()})
dates = all_dates[-days_back:]
print("load dates:", dates[0], "->", dates[-1])

summaries = []
for ld in dates:
    as_of = f"{ld} {run_hour:02d}:00:00"
    for d in incremental:
        summaries.append(run_dq(d["dataset_id"], "backfill", f"{d['load_date_column']} = '{ld}'", as_of))
# non-incremental tables (dimensions / reference) are checked in full once, at the end of the period
for d in [x for x in datasets if not x["load_date_column"]]:
    summaries.append(run_dq(d["dataset_id"], "backfill", "", f"{dates[-1]} {run_hour:02d}:00:00"))
print(len(summaries), "runs completed")

# %% CELL
build_reporting()
display(spark.table("dq_score_daily").orderBy("run_date", "dataset_id"))

# %% CELL
# Quick checks
display(spark.table("dq_run").groupBy("dataset_id", "status").count().orderBy("dataset_id", "status"))
display(spark.table("dq_quarantine").groupBy("dataset_id", "rule_id").count().orderBy("dataset_id", "rule_id"))
