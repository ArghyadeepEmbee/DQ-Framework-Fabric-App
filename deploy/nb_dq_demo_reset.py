# v3 revamp: wipes the framework registry + history (a copy is in Files/backup_v3) and registers the five demo datasets with their rules.
# Runs in DQ-Dev (default lakehouse lh_dq). __WS__ / __RETAIL__ / __MKT__ are replaced with real ids before the notebook runs.
import json
from pyspark.sql import functions as F
WS, RETAIL, MKT = "__WS__", "__RETAIL__", "__MKT__"
import sempy.fabric as fab
WS_NAME = fab.resolve_workspace_name(WS)   # the workspace that holds lh_retail / lh_marketing
SEV_W ={"Critical": 3, "Warning": 2, "Info": 1}
NOW = __import__("datetime").datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")

for t in ["dq_run", "dq_result", "dq_quarantine", "dq_profile", "dq_config_log", "dq_score_daily", "dq_dimension_daily",
          "dq_rule_coverage", "dq_rule", "dq_dataset"]:
    spark.sql(f"DELETE FROM {t}")

def insert(table, rows):
    target = spark.table(table)
    names = [f.name for f in target.schema]
    data = [tuple(None if r.get(c) is None else str(r.get(c)) for c in names) for r in rows]
    src = spark.createDataFrame(data, schema=", ".join(f"{c} string" for c in names))
    src.select(*[F.col(f.name).cast(f.dataType) for f in target.schema]).write.mode("append").insertInto(table)

OWNER = "owner@company.com"
def ds(dataset_id, lakehouse, lh_id, table, domain, pk, load_col="", pii=""):
    return {"dataset_id": dataset_id, "lakehouse": lakehouse, "schema_name": "dbo", "table_name": table, "layer": "", "domain": domain,
            "primary_key": pk, "owner_email": OWNER, "sla_hours": 24, "load_date_column": load_col, "pii_columns": pii,
            "is_active": True, "workspace_id": WS, "lakehouse_id": lh_id, "workspace_name": WS_NAME}
datasets = [
    ds("lh_retail.customers", "lh_retail", RETAIL, "customers", "Retail", "customer_id", pii="email,phone"),
    ds("lh_retail.products", "lh_retail", RETAIL, "products", "Retail", "product_id"),
    ds("lh_retail.orders", "lh_retail", RETAIL, "orders", "Retail", "order_id", load_col="load_date"),
    ds("lh_marketing.leads", "lh_marketing", MKT, "leads", "Marketing", "lead_id", pii="email"),
    ds("lh_marketing.countries", "lh_marketing", MKT, "countries", "Marketing", "country_code"),
]
insert("dq_dataset", datasets)

dim = {r.check_type: r.dimension for r in spark.table("dq_check_catalogue").collect()}
FK_CUST = {"ref_dataset": "lh_retail.customers", "ref_column": "customer_id"}
# (rule_id, dataset, column, check_type, params, threshold, severity, description)
R = [
    ("R-CUS-001", "lh_retail.customers", "customer_id", "not_null", {}, 100, "Critical", "Every customer has an id"),
    ("R-CUS-002", "lh_retail.customers", "customer_id", "unique", {}, 100, "Critical", "A customer id appears only once"),
    ("R-CUS-003", "lh_retail.customers", "email", "not_null", {}, 99, "Warning", "Customers should have an email"),
    ("R-CUS-004", "lh_retail.customers", "phone", "regex", {"pattern": "^[6-9][0-9]{9}$"}, 99, "Warning", "Phone is 10 digits starting 6-9"),
    ("R-CUS-005", "lh_retail.customers", "country_code", "reference_match", {"ref_dataset": "lh_marketing.countries", "ref_column": "country_code"}, 100, "Warning", "Country exists in the countries list"),
    ("R-CUS-006", "lh_retail.customers", "", "row_count_min", {"min": 500}, 100, "Critical", "At least 500 customers loaded"),
    ("R-PRD-001", "lh_retail.products", "product_id", "not_null", {}, 100, "Critical", "Every product has an id"),
    ("R-PRD-002", "lh_retail.products", "product_id", "unique", {}, 100, "Critical", "A product id appears only once"),
    ("R-PRD-003", "lh_retail.products", "unit_price", "range", {"min": 0.01}, 99.5, "Warning", "Price is above zero"),
    ("R-PRD-004", "lh_retail.products", "category", "allowed_values", {"values": ["Hardware", "Software", "Services"]}, 100, "Warning", "Category is one of the known categories"),
    ("R-ORD-001", "lh_retail.orders", "order_id", "not_null", {}, 100, "Critical", "Every order has an id"),
    ("R-ORD-002", "lh_retail.orders", "order_id", "unique", {}, 100, "Critical", "An order id appears only once"),
    ("R-ORD-003", "lh_retail.orders", "customer_id", "foreign_key", FK_CUST, 100, "Critical", "Every order belongs to an existing customer"),
    ("R-ORD-004", "lh_retail.orders", "product_id", "foreign_key", {"ref_dataset": "lh_retail.products", "ref_column": "product_id"}, 100, "Critical", "Every order is for an existing product"),
    ("R-ORD-005", "lh_retail.orders", "amount", "range", {"min": 0.01}, 100, "Warning", "Order amount is above zero"),
    ("R-ORD-006", "lh_retail.orders", "status", "allowed_values", {"values": ["Placed", "Shipped", "Delivered", "Cancelled"]}, 100, "Warning", "Order status is a known status"),
    ("R-ORD-007", "lh_retail.orders", "", "row_count_min", {"min": 100}, 100, "Critical", "At least 100 orders per load date"),
    ("R-LEA-001", "lh_marketing.leads", "lead_id", "unique", {}, 100, "Critical", "A lead id appears only once"),
    ("R-LEA-002", "lh_marketing.leads", "email", "not_null", {}, 100, "Critical", "Every lead has an email"),
    ("R-LEA-003", "lh_marketing.leads", "source", "allowed_values", {"values": ["Web", "Referral", "Event", "Ads"]}, 100, "Warning", "Lead source is a known source"),
    ("R-LEA-004", "lh_marketing.leads", "score", "range", {"min": 0, "max": 100}, 99.5, "Warning", "Lead score is between 0 and 100"),
    ("R-CTY-001", "lh_marketing.countries", "country_code", "not_null", {}, 100, "Critical", "Every country has a code"),
    ("R-CTY-002", "lh_marketing.countries", "country_code", "unique", {}, 100, "Critical", "A country code appears only once"),
    ("R-CTY-003", "lh_marketing.countries", "", "row_count_min", {"min": 10}, 100, "Critical", "At least 10 countries listed"),
]
rules = [{"rule_id": a, "dataset_id": b, "column_name": c or None, "dimension": dim[d], "check_type": d, "params_json": json.dumps(e), "threshold_pct": f,
          "severity": g, "weight": SEV_W[g], "is_active": True, "description": h, "version": 1, "modified_by": "demo_seed", "modified_at": NOW}
         for (a, b, c, d, e, f, g, h) in R]
insert("dq_rule", rules)

out = {"datasets": spark.table("dq_dataset").count(), "rules": spark.table("dq_rule").count(), "runs": spark.table("dq_run").count(),
       "results": spark.table("dq_result").count(), "quarantine": spark.table("dq_quarantine").count()}
notebookutils.fs.put("Files/v3_reset_result.json", json.dumps(out), True)
