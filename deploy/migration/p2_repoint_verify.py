import json
from pyspark.sql import functions as F
SALES = "303a5057-f9d2-4294-bcf0-68195f2204a9"
LH = {"lh_sales": "d596839f-ff04-4463-a46c-6aff822ebf89", "lh_crm": "9b35d61b-3089-43fd-867d-1dbe46321aba"}
NEW = {  # dataset_id: (lakehouse, schema, table, as_of date for the order chain or None, load filter flag)
  "bronze.sales_orders": ("lh_sales", "bronze", "orders",    True),
  "silver.sales_orders": ("lh_sales", "silver", "orders",    True),
  "gold.fact_sales":     ("lh_sales", "gold",   "sales",     True),
  "gold.dim_customer":   ("lh_crm",   "gold",   "customers", False),
  "ref.country":         ("lh_crm",   "ref",    "countries", False),
}
VERIFY = "v2-phase2-verify"; DAY = "2026-11-13"
ids = ",".join(f"'{k}'" for k in NEW)
old_rows = [r.asDict() for r in spark.sql(f"select dataset_id, lakehouse, schema_name, table_name, workspace_id, lakehouse_id from dq_dataset where dataset_id in ({ids})").collect()]
notebookutils.fs.put("Files/migration/p2_old_registry.json", json.dumps(old_rows, indent=1, default=str), True)

def repoint(back=False):
    if back:
        for r in old_rows:
            spark.sql(f"""update dq_dataset set lakehouse={('NULL' if r['lakehouse'] is None else repr(r['lakehouse']))}, schema_name={repr(r['schema_name'])},
              table_name={repr(r['table_name'])}, workspace_id=NULL, lakehouse_id=NULL where dataset_id={repr(r['dataset_id'])}""")
    else:
        for did, (lh, sch, tbl, _) in NEW.items():
            spark.sql(f"""update dq_dataset set lakehouse='{lh}', schema_name='{sch}', table_name='{tbl}',
              workspace_id='{SALES}', lakehouse_id='{LH[lh]}' where dataset_id='{did}'""")

# previous latest run per dataset (before this verification), captured first
def prev_run(did, chain):
    q = f"select run_id from dq_run where dataset_id='{did}' and pipeline_run_id <> '{VERIFY}'" + (f" and run_date = '{DAY}'" if chain else "") + " order by end_ts desc limit 1"
    rows = spark.sql(q).collect(); return rows[0][0] if rows else None
prev = {did: prev_run(did, chain) for did, (_, _, _, chain) in NEW.items()}

repoint()
out = {"prev_runs": prev, "engine": {}, "compare": {}}
try:
    for did, (_, _, _, chain) in NEW.items():
        params = {"dataset_id": did, "pipeline_run_id": VERIFY, "fail_on_critical": "false",
                  "load_filter": f"load_date = '{DAY}'" if chain else "", "as_of_ts": f"{DAY} 09:00:00" if chain else ""}
        try: out["engine"][did] = str(notebookutils.notebook.run("nb_dq_engine", 1800, params))[:300]
        except Exception as e: out["engine"][did] = "ERROR " + str(e)[:300]
    new_run = {r.dataset_id: r.run_id for r in spark.sql(f"select dataset_id, run_id from (select dataset_id, run_id, row_number() over (partition by dataset_id order by end_ts desc) rn from dq_run where pipeline_run_id='{VERIFY}') where rn=1").collect()}
    mismatches = []
    for did, pr in prev.items():
        nr = new_run.get(did)
        if not pr or not nr: out["compare"][did] = {"error": f"missing run (prev={pr}, new={nr})"}; mismatches.append((did, "missing run")); continue
        a = spark.table("dq_result").where(F.col("run_id") == pr).select("rule_id", "check_type", F.col("status").alias("s_old"), F.col("records_checked").alias("c_old"), F.col("records_failed").alias("f_old"))
        b = spark.table("dq_result").where(F.col("run_id") == nr).select("rule_id", F.col("status").alias("s_new"), F.col("records_checked").alias("c_new"), F.col("records_failed").alias("f_new"))
        j = a.join(b, "rule_id", "full_outer")
        diff = j.where((F.col("s_old").eqNullSafe(F.col("s_new")) == False) | (F.col("c_old").eqNullSafe(F.col("c_new")) == False) | (F.col("f_old").eqNullSafe(F.col("f_new")) == False)).collect()
        rows = [r.asDict() for r in diff]
        hard = [r for r in rows if r.get("check_type") != "freshness"]
        out["compare"][did] = {"rules_old": a.count(), "rules_new": b.count(), "different": rows, "different_non_freshness": len(hard)}
        if hard: mismatches.append((did, f"{len(hard)} rule(s) differ"))
    out["mismatches"] = mismatches
    if mismatches:
        repoint(back=True); out["result"] = "ROLLED BACK"
    else:
        out["result"] = "OK - registry points at DQ-Sales"
except Exception as e:
    repoint(back=True); out["result"] = "ROLLED BACK after error: " + str(e)[:400]
notebookutils.fs.put("Files/migration/p2_verify.json", json.dumps(out, indent=1, default=str), True)
notebookutils.notebook.exit(out["result"])
