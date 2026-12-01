# %% CELL
#@RUN nb_dq_lib

# %% CELL
# 01 - SETUP (run once). Prerequisite: upload the folder "dq_data" to  lh_dq > Files  (so you have Files/dq_data/source and /config)
ensure_dq_tables()            # dq_dataset, dq_rule, dq_run, dq_result, dq_quarantine, dq_check_catalogue, dq_profile

# %% CELL
load_source_tables()          # synthetic Bronze/Silver/Gold + dim + reference tables  (replace with customer data / shortcuts later)

# %% CELL
load_config()                 # pilot datasets + 53 rules from CSV into dq_dataset / dq_rule

# %% CELL
display(spark.table("dq_dataset"))
display(spark.table("dq_rule").groupBy("dataset_id", "severity").count().orderBy("dataset_id", "severity"))
