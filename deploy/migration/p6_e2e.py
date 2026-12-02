import struct, pyodbc, json
SERVER = "ckmyu4mnjwou3l42vpr5zjbmwi-pxwem3jdh6uudlfcpdx6rmjmze.database.fabric.microsoft.com"
DB = "sqldb_dq_config-bac33bd4-4efc-4f56-9a72-af81e15fe4c8"
SALES = "303a5057-f9d2-4294-bcf0-68195f2204a9"; CRM = "9b35d61b-3089-43fd-867d-1dbe46321aba"
DID = "lh_crm.silver.leads"
out = {}
tok = notebookutils.credentials.getToken("https://database.windows.net/").encode("utf-16-le")
cn = pyodbc.connect(f"DRIVER={{ODBC Driver 18 for SQL Server}};SERVER={SERVER};DATABASE={DB};Encrypt=yes", attrs_before={1256: struct.pack(f"<I{len(tok)}s", len(tok), tok)})
cur = cn.cursor()
def dataset_edit(active):
    cur.execute("insert into dbo.dataset_edit (dataset_id, lakehouse, schema_name, table_name, layer, owner_email, sla_hours, is_active, modified_by, applied, workspace_id, lakehouse_id) values (?,?,?,?,?,?,?,?,?,0,?,?)",
                DID, "lh_crm", "silver", "leads", "Silver", "crm.owner@example.com", 24, 1 if active else 0, "e2e-test", SALES, CRM)
    cn.commit()
def rule_edit(rid, check, col, params, sev, thr):
    cur.execute("insert into dbo.rule_edit (rule_id, dataset_id, column_name, dimension, check_type, params_json, threshold_pct, severity, is_active, description, modified_by, applied) values (?,?,?,?,?,?,?,?,1,?,?,0)",
                rid, DID, col, "Completeness", check, json.dumps(params), thr, sev, f"e2e {check} on {col}", "e2e-test")
    cn.commit()
def sync(): return str(notebookutils.notebook.run("nb_dq_config_sync", 1200))[:300]
try:
    # wizard step 1-2: save inactive, sync, profile
    dataset_edit(False); out["sync1"] = sync()
    row = spark.table("dq_dataset").where(f"dataset_id = '{DID}'").collect()
    out["registry_after_sync1"] = [r.asDict() for r in row]
    out["profile_run"] = str(notebookutils.notebook.run("nb_dq_profile", 1200, {"dataset_id": DID}))[:200]
    prof = spark.table("dq_profile").where(f"dataset_id = '{DID}'")
    out["profile_columns"] = [r["column_name"] for r in prof.select("column_name").collect()]
    # wizard step 3: final dataset (active) + rules
    dataset_edit(True)
    rule_edit("R-LEA-001", "not_null", "lead_id", {}, "Critical", 100)
    rule_edit("R-LEA-002", "unique", "lead_id", {}, "Critical", 100)
    rule_edit("R-LEA-003", "regex", "email", {"pattern": "^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$"}, "Warning", 99)
    rule_edit("R-LEA-004", "row_count_min", "", {"min": 100}, "Critical", 100)
    out["sync2"] = sync()
    out["rules_in_dq_rule"] = [r.asDict() for r in spark.table("dq_rule").where(f"dataset_id = '{DID}'").select("rule_id", "check_type", "severity", "is_active", "modified_by").collect()]
    out["registry_final"] = [r.asDict() for r in spark.table("dq_dataset").where(f"dataset_id = '{DID}'").select("dataset_id", "lakehouse", "schema_name", "table_name", "workspace_id", "lakehouse_id", "is_active").collect()]
    out["engine"] = str(notebookutils.notebook.run("nb_dq_engine", 1800, {"dataset_id": DID, "pipeline_run_id": "e2e-test", "fail_on_critical": "false", "load_filter": "", "as_of_ts": ""}))[:400]
    out["log"] = [r.asDict() for r in spark.table("dq_config_log").where("item_key like 'lh_crm%' or item_key like 'R-LEA%'").select("item_key", "outcome", "message").collect()]
except Exception as e:
    out["error"] = str(e)[:800]
notebookutils.fs.put("Files/migration/p6_e2e.json", json.dumps(out, indent=1, default=str), True)
notebookutils.notebook.exit("e2e done")
