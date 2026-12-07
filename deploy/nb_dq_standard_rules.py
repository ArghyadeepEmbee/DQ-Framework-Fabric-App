# nb_dq_standard_rules
# The central library of STANDARD rules per data stage (Bronze / Silver / Gold) -> lh_dq.dq_standard_rule,
# and the data stage(s) each check type is used in -> dq_check_catalogue.data_stage.
# The DQ app reads dq_standard_rule when a dataset is onboarded or edited: the user picks a column, then picks rules
# from the library of the dataset's stage (None and Reference use the Bronze library). Every pick becomes one dq_rule
# row (one rule per column), tagged with its std_rule_id so results can be tracked per standard rule and per column.
# Safe to re-run: both tables are rewritten from the lists below. Rules already assigned to datasets (dq_rule) are not touched.
import json
from pyspark.sql import functions as F

EMAIL = r"^[^@\s]+@[^@\s]+\.[^@\s]+$"
MOBILE = r"^(\+?91[\s-]?)?[6-9][0-9]{9}$"
PAN = r"^[A-Z]{5}[0-9]{4}[A-Z]$"
AADHAAR = r"^[2-9][0-9]{3}\s?[0-9]{4}\s?[0-9]{4}$"
GSTIN = r"^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$"
PIN = r"^[1-9][0-9]{5}$"

ANY, TEXT, NUM, DATES, TS, TEXTNUM = "any", "string", "numeric", "date,timestamp", "timestamp", "string,numeric"

# kind -> (rule name, check_type, dimension, scope, column types, params, inputs, description)
#   scope   : column = picked per column, table = applies to the whole table
#   params  : `{col}` is replaced by the column name; `{x}` by the value of input x
#   inputs  : what the user fills in when assigning the rule, "key:type:label;..." (type = number | text | list | dataset | column,
#             a trailing ? = optional)
#             "@load_date" = needs the dataset's load date column, "@schema" = expected columns from the profile,
#             "@metric" = the column is the metric and the load date column is the day
K = {
    "not_null":     ("Not null or blank", "not_null", "Completeness", "column", ANY, {}, "", "Every row has a value in this column (empty text counts as missing)."),
    "unique":       ("Unique values", "unique", "Uniqueness", "column", ANY, {}, "", "No two rows share the same value in this column."),
    "dup_rows":     ("No duplicate rows", "duplicate_rows", "Uniqueness", "table", "", {}, "", "No row is an exact copy of another row (for example ingest retries)."),
    "email":        ("Email format", "regex", "Validity", "column", TEXT, {"pattern": EMAIL}, "", "Value looks like name@domain.tld."),
    "mobile":       ("Mobile number (10 digits)", "regex", "Validity", "column", TEXTNUM, {"pattern": MOBILE}, "", "Indian mobile number: 10 digits starting with 6-9, optional +91."),
    "pan":          ("PAN format", "regex", "Validity", "column", TEXT, {"pattern": PAN}, "", "5 letters, 4 digits, 1 letter (ABCDE1234F)."),
    "aadhaar":      ("Aadhaar number (12 digits)", "regex", "Validity", "column", TEXTNUM, {"pattern": AADHAAR}, "", "12 digits, not starting with 0 or 1; a space after every 4 digits is allowed."),
    "gstin":        ("GSTIN format", "regex", "Validity", "column", TEXT, {"pattern": GSTIN}, "", "15-character GST number (state code, PAN, entity, Z, check digit)."),
    "pin":          ("PIN code (6 digits)", "regex", "Validity", "column", TEXTNUM, {"pattern": PIN}, "", "Indian PIN code: 6 digits, not starting with 0."),
    "length":       ("Text length between limits", "custom_sql", "Validity", "column", TEXT, {"expr": "length(`{col}`) BETWEEN {min_len} AND {max_len}"},
                     "min_len:number:Min length;max_len:number:Max length", "Length of the text is within the limits you set."),
    "numeric_text": ("Text is a number", "data_type", "Validity", "column", TEXT, {"type": "double"}, "", "Text value can be read as a number."),
    "date_text":    ("Text is a date", "data_type", "Validity", "column", TEXT, {"type": "date"}, "", "Text value can be read as a date (yyyy-MM-dd)."),
    "non_negative": ("Not negative", "range", "Validity", "column", NUM, {"min": 0}, "", "Value is zero or more."),
    "percent":      ("Percentage 0 to 100", "range", "Validity", "column", NUM, {"min": 0, "max": 100}, "", "Value is between 0 and 100."),
    "range":        ("Value between limits", "range", "Validity", "column", NUM, {}, "min:number?:Min;max:number?:Max", "Value is within the limits you set (leave one empty for no limit)."),
    "allowed":      ("Allowed values only", "allowed_values", "Validity", "column", TEXTNUM, {}, "values:list:Allowed values (comma separated)", "Value is one of the listed values."),
    "no_future":    ("Date not in the future", "custom_sql", "Validity", "column", DATES, {"expr": "`{col}` <= current_timestamp()"}, "", "Date or time is not later than now."),
    "trimmed":      ("No leading or trailing spaces", "custom_sql", "Consistency", "column", TEXT, {"expr": "`{col}` = trim(`{col}`)"}, "", "Text has no spaces at the start or end."),
    "upper":        ("Upper-case code", "custom_sql", "Consistency", "column", TEXT, {"expr": "`{col}` = upper(`{col}`)"}, "", "Code is written in capital letters (IN, not in)."),
    "date_order":   ("Not before another date", "cross_column", "Consistency", "column", DATES, {"expr": "`{col}` >= `{start_col}`"},
                     "start_col:column:Must not be before (column)", "This date is not earlier than another date column (for example ship_date after order_date)."),
    "ref":          ("Exists in reference dataset", "reference_match", "Accuracy", "column", ANY, {},
                     "ref_dataset:dataset:Reference dataset;ref_column:text:Column in the reference dataset", "Value exists in a reference dataset (for example a country list)."),
    "fk":           ("Exists in parent dataset", "foreign_key", "Referential integrity", "column", ANY, {},
                     "ref_dataset:dataset:Parent dataset;ref_column:text:Key column in the parent dataset", "Key exists in the parent dataset (for example customer_id in customers)."),
    "freshness":    ("Fresh within SLA", "freshness", "Timeliness", "column", TS, {}, "", "The newest timestamp in this column is within the dataset's freshness SLA."),
    "not_empty":    ("Table not empty", "row_count_min", "Volume", "table", "", {"min": 1}, "", "The table (or the checked load) has at least one row."),
    "volume":       ("Daily volume within 20%", "volume_change", "Volume", "table", "", {"pct": 20, "window": 7}, "@load_date",
                     "Rows of the latest load are within 20% of the average of the last 7 loads (needs a load date column)."),
    "schema":       ("Schema unchanged", "schema_drift", "Schema", "table", "", {}, "@schema", "Columns and data types are the same as when the dataset was profiled."),
    "recon_count":  ("Row count matches previous stage", "recon_count", "Reconciliation", "table", "", {"tolerance_pct": 5},
                     "source_dataset:dataset:Previous-stage dataset", "Row count is within 5% of the previous-stage dataset."),
    "recon_sum":    ("Total matches previous stage", "recon_sum", "Reconciliation", "column", NUM, {"tolerance_pct": 1},
                     "source_dataset:dataset:Previous-stage dataset;source_column:text?:Column in that dataset (empty = same name)", "Sum of this column is within 1% of the same total in the previous-stage dataset."),
    "anomaly":      ("Daily average within normal range", "anomaly_zscore", "Statistical", "column", NUM, {"agg": "avg", "window": 7, "z": 3}, "@metric",
                     "Today's average is within 3 standard deviations of the last 7 loads (needs a load date column)."),
    "custom":       ("Custom condition", "custom_sql", "Business rule", "table", "", {}, "expr:text:Condition every row must meet (Spark SQL)", "A business condition every row must meet, for example discount_pct <= 30."),
}

C, W, I = "Critical", "Warning", "Info"
# stage -> [(kind, threshold %, severity, params override)]
STAGES = {
    # Bronze = raw landing: is the data there, are keys filled, are identifiers well formed, did the load arrive on time
    "Bronze": [("not_null", 100, C), ("unique", 100, C), ("dup_rows", 100, W), ("email", 99, W), ("mobile", 99, W), ("pan", 99, W),
               ("aadhaar", 99, W), ("gstin", 99, W), ("pin", 99, W), ("length", 99, W), ("numeric_text", 100, W), ("date_text", 100, W),
               ("freshness", 100, C), ("not_empty", 100, C), ("volume", 100, W), ("schema", 100, C)],
    # Silver = cleaned and conformed: everything valid, consistent and unique
    "Silver": [("not_null", 100, C), ("unique", 100, C), ("dup_rows", 100, C), ("email", 100, W), ("mobile", 100, W), ("pan", 100, W),
               ("aadhaar", 100, W), ("gstin", 100, W), ("pin", 100, W), ("length", 100, W), ("non_negative", 99.5, W), ("percent", 100, W),
               ("range", 99.5, W), ("allowed", 100, W), ("no_future", 100, W), ("date_order", 100, W), ("trimmed", 99, W), ("upper", 100, W),
               ("ref", 100, W), ("freshness", 100, C), ("not_empty", 100, C), ("recon_count", 100, W), ("schema", 100, C), ("custom", 100, W)],
    # Gold = business ready: integrity with parents, reconciled with the previous stage, business rules
    "Gold":   [("not_null", 100, C), ("unique", 100, C), ("dup_rows", 100, C), ("fk", 100, C), ("ref", 100, W), ("email", 100, W),
               ("mobile", 100, W), ("pan", 100, W), ("aadhaar", 100, W), ("non_negative", 100, W), ("range", 100, W), ("allowed", 100, W),
               ("no_future", 100, W), ("date_order", 100, W), ("recon_count", 100, W, {"tolerance_pct": 1}), ("recon_sum", 100, W),
               ("anomaly", 100, I), ("freshness", 100, C), ("not_empty", 100, C), ("custom", 100, W)],
}
ABBR = {"Bronze": "BRZ", "Silver": "SLV", "Gold": "GLD"}

rows = []
for stage, picks in STAGES.items():
    for i, pick in enumerate(picks, 1):
        kind, thr, sev = pick[:3]
        name, check, dim, scope, types, params, inputs, desc = K[kind]
        p = {**params, **(pick[3] if len(pick) > 3 else {})}
        rows.append((f"STD-{ABBR[stage]}-{i:02d}", stage, i, name, check, dim, scope, types, json.dumps(p), inputs, float(thr), sev, desc, True))

SCHEMA = ("std_rule_id string, data_stage string, sort_order int, rule_name string, check_type string, dimension string, scope string, "
          "column_types string, params_json string, inputs string, threshold_pct double, severity string, description string, is_active boolean")
std = spark.createDataFrame(rows, SCHEMA)
std.write.format("delta").mode("overwrite").option("overwriteSchema", "true").saveAsTable("dq_standard_rule")

# dq_check_catalogue.data_stage = the stage libraries a check type is used in ("Bronze, Silver, Gold"); empty = not in any library
order = {"Bronze": 1, "Silver": 2, "Gold": 3}
used = {}
for r in rows: used.setdefault(r[4], set()).add(r[1])
stage_of = spark.createDataFrame([(k, ", ".join(sorted(v, key=order.get))) for k, v in used.items()], "check_type string, data_stage string")
cat = spark.table("dq_check_catalogue")
cat = cat.drop("data_stage") if "data_stage" in cat.columns else cat
cat = cat.join(stage_of, "check_type", "left").select(*[c for c in spark.table("dq_check_catalogue").columns if c != "data_stage"], "data_stage")
cat = cat.localCheckpoint()          # break the lineage to the table we are about to overwrite
cat.write.format("delta").mode("overwrite").option("overwriteSchema", "true").saveAsTable("dq_check_catalogue")

summary = {s: sum(1 for r in rows if r[1] == s) for s in STAGES}
print("dq_standard_rule:", summary, "| dq_check_catalogue rows:", spark.table("dq_check_catalogue").count())
notebookutils.notebook.exit(json.dumps(summary))
