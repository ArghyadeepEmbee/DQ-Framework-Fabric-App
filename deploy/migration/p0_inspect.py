import json
ds = [r.asDict() for r in spark.table("dq_dataset").select("dataset_id","lakehouse","schema_name","table_name","layer","is_active").collect()]
rl = [r.asDict() for r in spark.table("dq_rule").groupBy("dataset_id").count().collect()]
extra = [r.asDict() for r in spark.table("dq_rule").where("rule_id like '%TEST%' or modified_by is not null").select("rule_id","dataset_id","check_type","is_active","modified_by","version").collect()]
log = [r.asDict() for r in spark.table("dq_config_log").collect()]
notebookutils.fs.put("Files/migration/inspect.json", json.dumps({"datasets": ds, "rules_per_dataset": rl, "edited_rules": extra, "config_log": log}, default=str, indent=1), True)
notebookutils.notebook.exit("ok")
