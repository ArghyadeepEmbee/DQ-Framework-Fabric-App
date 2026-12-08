dataset_ids = ""                 # parameter: comma-separated dataset ids to check; empty = every active dataset
load_date = ""                   # parameter (optional) yyyy-mm-dd: tables with a load date column are checked for that day only
as_of_ts = ""                    # parameter (optional) 'YYYY-MM-DD HH:MM:SS' that freshness is measured against (default: now)
pipeline_run_id = "dq-console"   # parameter: stamped on dq_run so the runs can be traced back to the app
# %%
%run nb_dq_lib
# %%
# nb_dq_run_selected - runs the DQ checks of SEVERAL datasets in ONE Spark session (the app's "Run selected"),
# then rebuilds the reporting tables once. Same engine and results as pl_dq_master's per-dataset runs, without
# starting a new session per dataset. A dataset that errors is recorded (dq_run status Error) and the others still run.
# No Teams message is sent from here (alerts belong to the gate pipelines).
import json, time
from concurrent.futures import ThreadPoolExecutor

# changes saved in the app (new datasets, rule edits, deletes) reach the DQ tables first, so these checks use them
try: sync_config(verbose=False)
except Exception as ex: print(f"config sync skipped: {str(ex)[:300]}")

active ={r.dataset_id: r.asDict() for r in spark.table("dq_dataset").where("is_active").collect()}
wanted = [x.strip() for x in dataset_ids.split(",") if x.strip()] or sorted(active)
t0 = time.time()

def check_one(did):
    ds = active.get(did)
    if not ds:
        return {"dataset_id": did, "status": "Skipped", "message": "not registered or retired"}
    flt = f"{ds['load_date_column']} = '{load_date}'" if load_date and ds.get("load_date_column") else ""
    t = time.time()
    try:
        s = run_dq(did, pipeline_run_id, flt, as_of_ts or None)
        return {"dataset_id": did, "status": s["status"], "dq_score": s["dq_score"], "gate": s["gate"],
                "critical_failed_rules": s["critical_failed_rules"], "seconds": round(time.time() - t, 1)}
    except Exception as e:                                  # run_dq already wrote an Error run for it
        return {"dataset_id": did, "status": "Error", "message": str(e)[:300], "seconds": round(time.time() - t, 1)}

# the datasets are independent and only APPEND to dq_run / dq_result / dq_quarantine (no Delta write conflicts),
# so up to 4 are checked at the same time in this one Spark session: the run takes about as long as the slowest dataset
with ThreadPoolExecutor(max_workers=max(1, min(4, len(wanted)))) as pool:
    results = list(pool.map(check_one, wanted))
for r in results: print(r)

build_reporting()
summary = {"datasets": len(wanted), "checked": sum(1 for r in results if r["status"] not in ("Skipped", "Error")),
           "errors": sum(1 for r in results if r["status"] == "Error"), "seconds": round(time.time() - t0, 1), "results": results}
print(json.dumps(summary, default=str))
notebookutils.notebook.exit(json.dumps(summary, default=str)[:60000])
