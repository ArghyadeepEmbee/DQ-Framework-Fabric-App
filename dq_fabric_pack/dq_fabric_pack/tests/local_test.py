"""Runs the notebook sources locally with a local Spark session (same code that runs in Fabric)."""
import os, re, sys, shutil, tempfile
from pyspark.sql import SparkSession
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE); SRC = os.path.join(ROOT, "notebooks_src")
wh = tempfile.mkdtemp(prefix="dq_wh_")
spark = (SparkSession.builder.master("local[4]").appName("dq_local_test").config("spark.sql.warehouse.dir", wh)
         .config("spark.sql.shuffle.partitions", "8").config("spark.ui.enabled", "false").getOrCreate())
spark.sparkContext.setLogLevel("ERROR")
ns = {"spark": spark, "FILES_DIR": os.path.join(ROOT, "dq_data"), "TABLE_FORMAT": "parquet",
      "display": lambda df, *a, **k: df.show(40, truncate=60)}

def run(name, overrides=None):
    code = open(os.path.join(SRC, name)).read().replace("#@RUN nb_dq_lib", "")
    for k, v in (overrides or {}).items():       # emulate pipeline parameter injection into the parameters cell
        code = re.sub(rf'^{k} = ".*?"', f'{k} = {v!r}', code, count=1, flags=re.M)
    exec(compile(code, name, "exec"), ns)

run("nb_dq_lib.py")
mode = sys.argv[1] if len(sys.argv) > 1 else "all"
if mode in ("all", "setup"): run("nb_dq_setup.py")
if mode in ("all", "backfill"): run("nb_dq_backfill.py")
if mode in ("all", "profile"): run("nb_dq_profile.py")
if mode in ("all", "engine"):
    try: run("nb_dq_engine.py", {"dataset_id": "silver.sales_orders", "load_filter": "load_date = '2026-11-13'", "as_of_ts": "2026-11-13 09:00:00", "fail_on_critical": "true"})
    except Exception as e: print("GATE RAISED (expected on the incident day):", str(e)[:200])
shutil.rmtree(wh, ignore_errors=True)
