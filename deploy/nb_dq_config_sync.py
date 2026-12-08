# (no parameters)
# %%
%run nb_dq_lib
# %%
# nb_dq_config_sync - brings the DQ tables (dq_dataset, dq_rule, dq_quarantine status, dq_profile, history deletes) up to
# date with the changes saved in the DQ app. The app's functions write them to the config database (sqldb_dq_config) and
# show them at once; this is only the copy into lh_dq. pl_dq_master runs it first ("Sync config"); nb_dq_run_selected
# and build_reporting run the same sync_config() at the start and end of every check job. The logic lives in nb_dq_lib.
import json
summary = sync_config()
notebookutils.notebook.exit(json.dumps(summary, default=str))
