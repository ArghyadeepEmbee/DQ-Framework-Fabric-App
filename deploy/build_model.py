"""Builds the Direct Lake semantic model definition (model.bim) for 'DQ Model' (guide step 11).

Usage: python build_model.py <sql_endpoint_connection_string> <sql_endpoint_id> <out_dir>
Writes <out_dir>/model.bim and <out_dir>/definition.pbism.
"""
import json, os, re, sys

TABLES = {
    "dq_dataset": "dataset_id string, lakehouse string, schema_name string, table_name string, layer string, domain string, "
                  "primary_key string, owner_email string, sla_hours int, load_date_column string, pii_columns string, is_active boolean, "
                  "workspace_id string, lakehouse_id string",
    "dq_rule": "rule_id string, dataset_id string, column_name string, dimension string, check_type string, params_json string, "
               "threshold_pct decimal(5,2), severity string, weight int, is_active boolean, description string, version int, "
               "modified_by string, modified_at timestamp",
    "dq_run": "run_id string, pipeline_run_id string, dataset_id string, load_filter string, run_date date, start_ts timestamp, "
              "end_ts timestamp, status string, dq_score double, rating string, rules_total int, rules_failed int, critical_failed_rules string",
    "dq_result": "run_id string, rule_id string, dataset_id string, dimension string, check_type string, column_name string, "
                 "severity string, weight int, records_checked bigint, records_failed bigint, pass_pct double, metric_value double, "
                 "threshold_pct double, status string, sample_failed_keys string, error_message string, run_date date",
    "dq_quarantine": "run_id string, rule_id string, dataset_id string, record_key string, record_json string, failure_reason string, "
                     "remediation_status string, quarantined_at timestamp, run_date date",
    "dq_score_daily": "run_date date, run_id string, dataset_id string, layer string, domain string, owner_email string, status string, "
                      "dq_score double, rating string, rules_total int, rules_failed int, critical_failed_rules string, has_critical_failure boolean",
    "dq_dimension_daily": "run_date date, dataset_id string, dimension string, dimension_score double, rules_failed bigint, rules_total bigint",
    "dq_rule_coverage": "dataset_id string, layer string, domain string, active_rules bigint, critical_rules bigint, dimensions_covered bigint",
    # read by the DQ console (onboarding wizard, refused edits, rule form)
    "dq_profile": "dataset_id string, column_name string, data_type string, row_count bigint, null_count bigint, null_pct double, "
                  "distinct_count bigint, min_value string, max_value string, top_values string, top_patterns string, profiled_at timestamp",
    "dq_config_log": "log_ts timestamp, source string, edit_id int, item_key string, outcome string, message string",
    "dq_check_catalogue": "dimension string, check_type string, level string, description string, params_example string, "
                          "default_threshold string, default_severity string",
}

MEASURES = {
    "dq_score_daily": [
        # Both measures look at the latest run_date in the current filter context, so a card / alert tile shows
        # "today" rather than an all-history average, while charts by date or by table still show each point's own value.
        ("Overall DQ Score",
         "VAR d = MAX ( dq_score_daily[run_date] ) RETURN CALCULATE ( AVERAGE ( dq_score_daily[dq_score] ), dq_score_daily[run_date] = d )",
         "0.00"),
        ("Datasets Failed",
         'VAR d = MAX ( dq_score_daily[run_date] ) RETURN CALCULATE ( DISTINCTCOUNT ( dq_score_daily[dataset_id] ), dq_score_daily[status] = "Failed", dq_score_daily[run_date] = d ) + 0',
         "0"),
        ("Avg DQ Score (all days)", "AVERAGE ( dq_score_daily[dq_score] )", "0.00"),
        ("Latest Run Date", "MAX ( dq_score_daily[run_date] )", "d mmm yyyy"),
    ],
    "dq_dimension_daily": [
        ("Dimension Score", "AVERAGE ( dq_dimension_daily[dimension_score] )", "0.00"),
    ],
    "dq_result": [
        ("Failing Critical", 'CALCULATE ( COUNTROWS ( dq_result ), dq_result[severity] = "Critical", dq_result[status] IN { "Fail", "Error" } )', "0"),
        ("Rule Pass Rate",
         'VAR d = MAX ( dq_result[run_date] ) RETURN DIVIDE ( CALCULATE ( COUNTROWS ( dq_result ), dq_result[status] = "Pass", dq_result[run_date] = d ), CALCULATE ( COUNTROWS ( dq_result ), dq_result[run_date] = d ) )',
         "0.0%"),
    ],
    "dq_quarantine": [
        ("Quarantined Rows", "COUNTROWS ( dq_quarantine )", "#,0"),
        ("Open Quarantine", 'CALCULATE ( COUNTROWS ( dq_quarantine ), dq_quarantine[remediation_status] = "New" )', "#,0"),
    ],
}


def tabular_type(spark_type):
    t = spark_type.lower()
    if t == "string": return "string"
    if t in ("int", "bigint"): return "int64"
    if t == "double": return "double"
    if t.startswith("decimal"): return "decimal"
    if t in ("date", "timestamp"): return "dateTime"
    if t == "boolean": return "boolean"
    raise ValueError(spark_type)


def columns(ddl):
    # split on commas that are not inside decimal(p,s)
    for part in re.split(r",(?![^()]*\))", ddl):
        name, typ = part.strip().split(" ", 1)
        col = {"name": name, "dataType": tabular_type(typ), "sourceColumn": name, "summarizeBy": "none"}
        if typ in ("date",): col["formatString"] = "yyyy-mm-dd"
        if typ in ("timestamp",): col["formatString"] = "yyyy-mm-dd hh:nn:ss"
        yield col


def build(conn, endpoint_id):
    tables = []
    for name, ddl in TABLES.items():
        t = {
            "name": name,
            "columns": list(columns(ddl)),
            "partitions": [{
                "name": name, "mode": "directLake",
                "source": {"type": "entity", "entityName": name, "schemaName": "dbo", "expressionSource": "DatabaseQuery"},
            }],
        }
        if name in MEASURES:
            t["measures"] = [{"name": m, "expression": e, "formatString": f} for m, e, f in MEASURES[name]]
        tables.append(t)

    rels = [
        {"name": f"{t}_dataset", "fromTable": t, "fromColumn": "dataset_id", "toTable": "dq_dataset", "toColumn": "dataset_id"}
        for t, ddl in TABLES.items() if t != "dq_dataset" and "dataset_id string" in ddl
    ]
    # Inactive: dq_dataset already filters dq_result directly; a second active path would be ambiguous.
    rels.append({"name": "dq_result_run", "fromTable": "dq_result", "fromColumn": "run_id",
                 "toTable": "dq_run", "toColumn": "run_id", "isActive": False})

    return {
        "compatibilityLevel": 1604,
        "model": {
            "culture": "en-US",
            "defaultPowerBIDataSourceVersion": "powerBI_V3",
            "sourceQueryCulture": "en-US",
            "expressions": [{
                "name": "DatabaseQuery", "kind": "m",
                "expression": f'let\n    database = Sql.Database("{conn}", "{endpoint_id}")\nin\n    database',
            }],
            "tables": tables,
            "relationships": rels,
        },
    }


if __name__ == "__main__":
    conn, endpoint_id, out = sys.argv[1:4]
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, "model.bim"), "w", encoding="utf-8") as f:
        json.dump(build(conn, endpoint_id), f, indent=2)
    with open(os.path.join(out, "definition.pbism"), "w", encoding="utf-8") as f:
        json.dump({"version": "1.0", "settings": {}}, f)
    print("model written to", out)
