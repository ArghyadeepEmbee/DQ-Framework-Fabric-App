# %% CELL PARAMETERS
# Parameters cell (toggle "parameter cell" in Fabric). The pipeline overrides these values.
dataset_id = "silver.sales_orders"        # table to validate (key in dq_dataset)
pipeline_run_id = "manual"                # pass @pipeline().RunId from the pipeline
load_filter = ""                          # optional Spark SQL filter, e.g. load_date = '2026-11-22'  (empty = full table)
fail_on_critical = "true"                 # "true": raise so the pipeline stops; "false": return JSON for an If Condition gate
as_of_ts = ""                             # optional 'YYYY-MM-DD HH:MM:SS' used for freshness (default: now)

# %% CELL
#@RUN nb_dq_lib

# %% CELL
summary = run_dq(dataset_id, pipeline_run_id, load_filter, as_of_ts or None)
print(json.dumps(summary, indent=2))

# %% CELL
out = json.dumps(summary)
if str(fail_on_critical).lower() == "true" and summary["critical_failed_rules"]:
    raise Exception(f"DQ GATE BLOCKED {dataset_id}: Critical rules failed {summary['critical_failed_rules']} | {out}")
exit_notebook(out)        # pipeline If Condition can read: @json(activity('DQ Silver').output.result.exitValue).gate
