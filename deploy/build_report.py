"""Builds a PBIR report definition 'DQ Dashboard' on top of 'DQ Model' (guide step 11).

Usage: python build_report.py <workspace_name> <semantic_model_id> <out_dir>
"""
import json, os, sys

S = "https://developer.microsoft.com/json-schemas/fabric/item/report/definition"
RED, AMBER, GREEN = "#D64550", "#F2C14E", "#3BA272"


# ---------------------------------------------------------------- field helpers
def col(table, column, label=None):
    return {"Column": {"Expression": {"SourceRef": {"Entity": table}}, "Property": column}, "_label": label}


def msr(table, measure, label=None):
    return {"Measure": {"Expression": {"SourceRef": {"Entity": table}}, "Property": measure}, "_label": label}


def ref(field):
    kind = "Measure" if "Measure" in field else "Column"
    return kind, field[kind]["Expression"]["SourceRef"]["Entity"], field[kind]["Property"]


def clean(field):
    return {k: v for k, v in field.items() if k != "_label"}


def proj(field):
    _, t, p = ref(field)
    pr = {"field": clean(field), "queryRef": f"{t}.{p}", "nativeQueryRef": p}
    if field.get("_label"):
        pr["displayName"] = field["_label"]
    return pr


def lit(v):
    if isinstance(v, bool): return {"expr": {"Literal": {"Value": "true" if v else "false"}}}
    if isinstance(v, (int, float)): return {"expr": {"Literal": {"Value": f"{v}D"}}}
    return {"expr": {"Literal": {"Value": f"'{v}'"}}}


def heat(measure_field, low=80, mid=95, high=100):
    """Red -> amber -> green background for a matrix value."""
    _, t, p = ref(measure_field)
    rule = {"linearGradient3": {
        "min": {"color": {"Literal": {"Value": f"'{RED}'"}}, "value": {"Literal": {"Value": f"{low}D"}}},
        "mid": {"color": {"Literal": {"Value": f"'{AMBER}'"}}, "value": {"Literal": {"Value": f"{mid}D"}}},
        "max": {"color": {"Literal": {"Value": f"'{GREEN}'"}}, "value": {"Literal": {"Value": f"{high}D"}}},
        "nullColoringStrategy": {"strategy": {"Literal": {"Value": "'noColor'"}}}}}
    return {"values": [{
        "properties": {"backColor": {"solid": {"color": {"expr": {"FillRule": {
            "Input": clean(measure_field), "FillRule": rule}}}}}},
        "selector": {"data": [{"dataViewWildcard": {"matchingOption": 1}}], "metadata": f"{t}.{p}"}}]}


# ---------------------------------------------------------------- visual builders
def visual(name, vtype, x, y, w, h, buckets=None, title=None, objects=None, sort=None):
    v = {"$schema": f"{S}/visualContainer/1.0.0/schema.json", "name": name,
         "position": {"x": x, "y": y, "z": 0, "width": w, "height": h, "tabOrder": 0},
         "visual": {"visualType": vtype, "drillFilterOtherVisuals": True}}
    if buckets:
        v["visual"]["query"] = {"queryState": {b: {"projections": [proj(f) for f in fs]} for b, fs in buckets.items()}}
        if sort:
            field, direction = sort
            v["visual"]["query"]["sortDefinition"] = {"sort": [{"field": clean(field), "direction": direction}], "isDefaultSort": False}
    if objects:
        v["visual"]["objects"] = objects
    if title:
        v["visual"]["visualContainerObjects"] = {"title": [{"properties": {"show": lit(True), "text": lit(title)}}]}
    return v


def header(name, title, subtitle):
    runs = [{"textRuns": [{"value": title, "textStyle": {"fontWeight": "bold", "fontSize": "18pt"}}]},
            {"textRuns": [{"value": subtitle, "textStyle": {"fontSize": "10pt", "color": "#605E5C"}}]}]
    return visual(name, "textbox", 20, 4, 1000, 76, objects={"general": [{"properties": {"paragraphs": runs}}]})


def slicer(name, field, x, y, w, h, title, dropdown=False):
    _, t, c = ref(field)
    objs = {"header": [{"properties": {"show": lit(False)}}]}
    if dropdown:
        objs["data"] = [{"properties": {"mode": lit("Dropdown")}}]
    v = visual(name, "slicer", x, y, w, h, {"Values": [field]}, title, objs)
    # a dropdown opens over the visuals below it; with equal z the later-listed card sat on top and swallowed the clicks
    v["position"]["z"] = 100
    # hide the "(Blank)" member Direct Lake adds to dimension columns
    v["filterConfig"] = {"filters": [{
        "name": f"notblank_{name}", "field": clean(field), "type": "Advanced",
        "filter": {"Version": 2, "From": [{"Name": "s", "Entity": t, "Type": 0}],
                   "Where": [{"Condition": {"Not": {"Expression": {"Comparison": {
                       "ComparisonKind": 0,
                       "Left": {"Column": {"Expression": {"SourceRef": {"Source": "s"}}, "Property": c}},
                       "Right": {"Literal": {"Value": "null"}}}}}}}]}}]}
    return v


def card(name, field, x, y, w=236, h=110):
    return visual(name, "card", x, y, w, h, {"Values": [field]},
                  objects={"labels": [{"properties": {"fontSize": lit(28)}}]})


def no_axis_titles():
    return {"categoryAxis": [{"properties": {"showAxisTitle": lit(False)}}],
            "valueAxis": [{"properties": {"showAxisTitle": lit(False)}}]}


# ---------------------------------------------------------------- fields
DS = col("dq_dataset", "dataset_id", "Table")
LAYER = col("dq_dataset", "layer", "Layer")
SCORE = msr("dq_score_daily", "Overall DQ Score", "DQ score")
DIM_SCORE = msr("dq_dimension_daily", "Dimension Score", "Score")

exec_line = no_axis_titles()
exec_line["legend"] = [{"properties": {"showTitle": lit(False), "position": lit("Top")}}]
exec_bar = no_axis_titles()
exec_bar["valueAxis"][0]["properties"].update({"start": lit(80), "end": lit(100)})
exec_bar["labels"] = [{"properties": {"show": lit(True)}}]
exec_bar["dataPoint"] = [{"properties": {"fill": {"solid": {"color": lit("#118DFF")}}}}]

PAGES = [
    ("executive", "Executive", [
        header("hdr", "Data quality: executive overview",
               "Cards use each table's latest run, the same as the DQ console. Charts show each table and day. Score: 100 = all rules passed; below 90 needs attention."),
        slicer("slicer_layer", LAYER, 1040, 12, 220, 64, "Layer", dropdown=True),
        card("card_date", msr("dq_score_daily", "Latest Run Date"), 20, 84),
        card("card_score", msr("dq_score_daily", "Overall DQ Score"), 266, 84),
        card("card_failed", msr("dq_score_daily", "Datasets Failed"), 512, 84),
        card("card_passrate", msr("dq_result", "Rule Pass Rate"), 758, 84),
        card("card_openq", msr("dq_quarantine", "Open Quarantine"), 1004, 84, w=256),
        visual("bar_score", "clusteredBarChart", 20, 210, 470, 490,
               {"Category": [DS], "Y": [SCORE]}, "Latest DQ score by table (axis 80-100)", exec_bar, sort=(SCORE, "Ascending")),
        visual("line_score", "lineChart", 510, 210, 750, 490,
               {"Category": [col("dq_score_daily", "run_date", "Run date")], "Y": [SCORE],
                "Series": [col("dq_score_daily", "dataset_id", "Table")]}, "DQ score trend by table", exec_line),
    ]),
    ("dimensions", "Dimensions", [
        header("hdr", "Data quality by dimension",
               "Which kind of quality is weak. Green = 100, amber = 95, red = 80 or below. Blank = no rules of that kind for the table."),
        visual("matrix_dim", "pivotTable", 20, 84, 1240, 230,
               {"Rows": [col("dq_dimension_daily", "dataset_id", "Table")],
                "Columns": [col("dq_dimension_daily", "dimension", "Dimension")],
                "Values": [DIM_SCORE]}, "Average score by table and dimension (all days)", heat(DIM_SCORE)),
        visual("matrix_day", "pivotTable", 20, 330, 1240, 380,
               {"Rows": [col("dq_dimension_daily", "run_date", "Run date")],
                "Columns": [col("dq_dimension_daily", "dimension", "Dimension")],
                "Values": [DIM_SCORE]}, "Score by day and dimension (all tables)", heat(DIM_SCORE)),
    ]),
    ("table_detail", "Table detail", [
        header("hdr", "Rule results by table", "One row per rule per run. Use the filters on the left to focus on one table, status or severity."),
        slicer("slicer_ds", DS, 20, 84, 300, 230, "Table"),
        slicer("slicer_status", col("dq_result", "status", "Status"), 20, 330, 300, 130, "Rule status"),
        slicer("slicer_sev", col("dq_result", "severity", "Severity"), 20, 476, 300, 150, "Severity"),
        visual("tbl_result", "tableEx", 340, 84, 920, 626, {"Values": [
            col("dq_result", "run_date", "Run date"), col("dq_result", "dataset_id", "Table"), col("dq_result", "rule_id", "Rule"),
            col("dq_result", "dimension", "Dimension"), col("dq_result", "check_type", "Check"),
            col("dq_result", "column_name", "Column"), col("dq_result", "severity", "Severity"),
            col("dq_result", "status", "Status"), col("dq_result", "records_checked", "Rows checked"),
            col("dq_result", "records_failed", "Rows failed"), col("dq_result", "pass_pct", "Pass %")]}, "Rule results"),
    ]),
    ("failed_records", "Failed records", [
        header("hdr", "Failed records (quarantine)", "The actual rows that broke a Critical or Warning rule, for the data owner to fix. Personal data is hashed."),
        slicer("slicer_ds_q", DS, 20, 84, 300, 230, "Table"),
        slicer("slicer_rule_q", col("dq_quarantine", "rule_id", "Rule"), 20, 330, 300, 64, "Rule", dropdown=True),
        card("card_q", msr("dq_quarantine", "Quarantined Rows"), 20, 410, w=300),
        visual("tbl_q", "tableEx", 340, 84, 920, 626, {"Values": [
            col("dq_quarantine", "run_date", "Run date"), col("dq_quarantine", "dataset_id", "Table"),
            col("dq_quarantine", "rule_id", "Rule"), col("dq_quarantine", "record_key", "Record key"),
            col("dq_quarantine", "failure_reason", "Why it failed"),
            col("dq_quarantine", "remediation_status", "Fix status"), col("dq_quarantine", "record_json", "Row data")]}, "Quarantined records"),
    ]),
    ("rule_inventory", "Rule inventory", [
        header("hdr", "Rule inventory", "How well each table is covered, and the full list of rules the engine runs."),
        visual("tbl_cov", "tableEx", 20, 84, 1240, 200, {"Values": [
            col("dq_rule_coverage", "dataset_id", "Table"), col("dq_rule_coverage", "layer", "Layer"),
            col("dq_rule_coverage", "domain", "Domain"), col("dq_rule_coverage", "active_rules", "Active rules"),
            col("dq_rule_coverage", "critical_rules", "Critical rules"),
            col("dq_rule_coverage", "dimensions_covered", "Dimensions covered")]}, "Rule coverage by table"),
        visual("tbl_rules", "tableEx", 20, 300, 1240, 410, {"Values": [
            col("dq_rule", "rule_id", "Rule"), col("dq_rule", "dataset_id", "Table"), col("dq_rule", "column_name", "Column"),
            col("dq_rule", "dimension", "Dimension"), col("dq_rule", "check_type", "Check"), col("dq_rule", "severity", "Severity"),
            col("dq_rule", "threshold_pct", "Threshold %"), col("dq_rule", "is_active", "Active"),
            col("dq_rule", "description", "Description")]}, "Rules"),
    ]),
]


def write(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, indent=2)


def build(ws_name, model_id, out):
    write(f"{out}/definition.pbir", {
        "version": "4.0",
        "datasetReference": {"byPath": None, "byConnection": {
            "connectionString": None,
            "pbiServiceModelId": None,
            "pbiModelVirtualServerName": "sobe_wowvirtualserver",
            "pbiModelDatabaseName": model_id,
            "name": "EntityDataSource",
            "connectionType": "pbiServiceXmlaStyleLive"}},
    })
    write(f"{out}/definition/version.json", {"$schema": f"{S}/versionMetadata/1.0.0/schema.json", "version": "2.0.0"})
    write(f"{out}/definition/report.json", {
        "$schema": f"{S}/report/1.0.0/schema.json",
        "themeCollection": {"baseTheme": {"name": "CY24SU10", "reportVersionAtImport": "5.59", "type": "SharedResources"}},
        "layoutOptimization": "None",
    })
    write(f"{out}/definition/pages/pages.json", {
        "$schema": f"{S}/pagesMetadata/1.0.0/schema.json",
        "pageOrder": [p[0] for p in PAGES], "activePageName": PAGES[0][0]})
    for pid, title, visuals in PAGES:
        write(f"{out}/definition/pages/{pid}/page.json", {
            "$schema": f"{S}/page/1.0.0/schema.json", "name": pid, "displayName": title,
            "displayOption": "FitToPage", "height": 720, "width": 1280})
        for i, v in enumerate(visuals):
            v["position"]["tabOrder"] = i
            write(f"{out}/definition/pages/{pid}/visuals/{v['name']}/visual.json", v)


if __name__ == "__main__":
    ws_name, model_id, out = sys.argv[1:4]
    build(ws_name, model_id, out)
    print("report written to", out)
