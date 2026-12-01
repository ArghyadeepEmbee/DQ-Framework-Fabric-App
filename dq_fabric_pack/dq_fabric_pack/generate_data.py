"""
Synthetic data + DQ configuration generator for the Fabric DQ framework pilot.

Creates (in ./dq_data):
  source/   ref_country, dim_customer, bronze_sales_orders, silver_sales_orders, fact_sales
  config/   dq_dataset, dq_rule, dq_check_catalogue, pilot_scope, defect_manifest
Defects are planted with EXACT counts so the engine results can be verified.

Usage:  python generate_data.py [--end-date 2026-11-22] [--days 14] [--base-orders 1500]
"""
import argparse, json, os, string
import datetime as dt
import numpy as np
import pandas as pd

ap = argparse.ArgumentParser()
ap.add_argument("--end-date", default="2026-11-22")
ap.add_argument("--days", type=int, default=14)
ap.add_argument("--base-orders", type=int, default=1500)
ap.add_argument("--customers", type=int, default=3000)
ap.add_argument("--seed", type=int, default=42)
ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "dq_data"))
args = ap.parse_args()

rng = np.random.default_rng(args.seed)
END = dt.date.fromisoformat(args.end_date)
DAYS = [END - dt.timedelta(days=k) for k in range(args.days - 1, -1, -1)]
SRC, CFG = os.path.join(args.out, "source"), os.path.join(args.out, "config")
os.makedirs(SRC, exist_ok=True); os.makedirs(CFG, exist_ok=True)

# Incident days (index into DAYS) -> makes the trend charts interesting
I_NULL, I_PARTIAL, I_SPIKE = 4, 8, 11
manifest = []   # dataset, defect, load_date, rows
def note(ds, defect, day, n): manifest.append((ds, defect, str(day) if day else "", int(n)))

def pick(n_total, k, exclude=None):
    pool = np.setdiff1d(np.arange(n_total), exclude if exclude is not None else np.array([], dtype=int))
    k = min(k, len(pool))
    return rng.choice(pool, size=k, replace=False)

# --------------------------------------------------------------------- ref_country
ref = pd.DataFrame({
    "country_code": ["IN", "US", "UK", "AE", "SG", "AU", "DE", "CA", "FR", "JP"],
    "country_name": ["India", "United States", "United Kingdom", "United Arab Emirates", "Singapore",
                     "Australia", "Germany", "Canada", "France", "Japan"],
    "region": ["APAC", "AMER", "EMEA", "EMEA", "APAC", "APAC", "EMEA", "AMER", "EMEA", "APAC"],
})
ref["load_ts"] = pd.Timestamp(END.isoformat() + " 04:00:00")
ref.to_csv(f"{SRC}/ref_country.csv", index=False)
valid_countries = ref.country_code.tolist()

# --------------------------------------------------------------------- dim_customer
N = args.customers
first = ["Aarav", "Vivaan", "Aditya", "Ananya", "Diya", "Isha", "Rohan", "Kavya", "Arjun", "Meera", "Nikhil", "Pooja",
         "Rahul", "Sneha", "Vikram", "Neha", "Karan", "Priya", "Suresh", "Lakshmi", "John", "Emma", "Liam", "Olivia"]
last = ["Sharma", "Reddy", "Patel", "Iyer", "Gupta", "Nair", "Singh", "Rao", "Das", "Mehta", "Smith", "Brown", "Khan", "Joshi"]
states = ["Telangana", "Karnataka", "Maharashtra", "Tamil Nadu", "Delhi", "Gujarat", "Kerala", "West Bengal"]
dom = ["gmail.com", "outlook.com", "yahoo.in", "acme.co.in", "corp.example.com"]
L = list(string.ascii_uppercase)

def rand_pan():  return "".join(rng.choice(L, 5)) + "".join(rng.choice(list("0123456789"), 4)) + rng.choice(L)
def rand_gstin(pan): return f"{rng.integers(1, 38):02d}{pan}1Z{rng.choice(list('0123456789ABCDEFGHJKLMNPQRSTUVWXYZ'))}"

cust = pd.DataFrame({"customer_id": [f"C{i:07d}" for i in range(1, N + 1)]})
fn, ln = rng.choice(first, N), rng.choice(last, N)
cust["customer_name"] = [f"{a} {b}" for a, b in zip(fn, ln)]
cust["email"] = [f"{a.lower()}.{b.lower()}{i}@{rng.choice(dom)}" for i, (a, b) in enumerate(zip(fn, ln))]
cust["country_code"] = rng.choice(["IN", "US", "UK", "AE", "SG"], N, p=[.88, .04, .03, .03, .02])
cust["phone"] = [("+91" + str(rng.integers(6, 10)) + "".join(rng.choice(list("0123456789"), 9)))
                 if c == "IN" else ("+1" + "".join(rng.choice(list("0123456789"), 10)))
                 for c in cust.country_code]
cust["segment"] = rng.choice(["Consumer", "SMB", "Enterprise"], N, p=[.7, .22, .08])
b2b = cust.segment != "Consumer"
cust["pan"] = [rand_pan() if (b and c == "IN") else None for b, c in zip(b2b, cust.country_code)]
cust["gstin"] = [rand_gstin(p) if isinstance(p, str) else None for p in cust.pan]
cust["pin_code"] = [str(rng.integers(100000, 999999)) for _ in range(N)]
cust["state"] = rng.choice(states, N)
cust["created_date"] = [(END - dt.timedelta(days=int(d))).isoformat() for d in rng.integers(30, 1100, N)]
cust["is_active"] = rng.random(N) > 0.03
cust["load_ts"] = pd.Timestamp(END.isoformat() + " 04:00:00")

def corrupt(series, idx, fn_bad):
    s = series.copy()
    for i in idx: s.iloc[i] = fn_bad(s.iloc[i])
    return s
bad_email = pick(N, int(.015 * N))
cust["email"] = corrupt(cust["email"], bad_email, lambda v: rng.choice([v.replace("@", ""), v.split("@")[0] + "@", v.replace(".", " "), v.split("@")[0]]))
bad_phone = pick(N, int(.010 * N))
cust["phone"] = corrupt(cust["phone"], bad_phone, lambda v: v[:-4])
pan_rows = cust.index[cust.pan.notna()].to_numpy()
bad_pan = rng.choice(pan_rows, 24, replace=False)
cust.loc[bad_pan, "pan"] = [rand_pan().lower() for _ in bad_pan]
gst_rows = np.setdiff1d(cust.index[cust.gstin.notna()].to_numpy(), bad_pan)
bad_gst = rng.choice(gst_rows, 12, replace=False)
cust.loc[bad_gst, "gstin"] = cust.loc[bad_gst, "gstin"].str[:-3]
bad_pin = pick(N, 15)
cust["pin_code"] = corrupt(cust["pin_code"], bad_pin, lambda v: rng.choice([v[:5], "ABC" + v[3:], "0" + v[1:]]))
bad_name = pick(N, 10)
cust.loc[bad_name, "customer_name"] = [None if i % 2 else "  " for i in range(len(bad_name))]
bad_cc = pick(N, 8)
cust.loc[bad_cc, "country_code"] = "XX"
bad_future = pick(N, 5)
cust.loc[bad_future, "created_date"] = [(END + dt.timedelta(days=400 + 30 * i)).isoformat() for i in range(5)]
for d, n_ in [("invalid_email", len(bad_email)), ("invalid_phone", len(bad_phone)), ("invalid_pan", len(bad_pan)),
              ("invalid_gstin", len(bad_gst)), ("invalid_pin_code", len(bad_pin)), ("blank_customer_name", len(bad_name)),
              ("invalid_country_code", len(bad_cc)), ("future_created_date", len(bad_future))]:
    note("gold.dim_customer", d, None, n_)
cust = cust[["customer_id", "customer_name", "email", "phone", "pan", "gstin", "pin_code", "state",
             "country_code", "segment", "created_date", "is_active", "load_ts"]]
cust.to_csv(f"{SRC}/dim_customer.csv", index=False)
cust_ids = cust.customer_id.to_numpy()

# --------------------------------------------------------------------- orders (bronze -> silver -> gold)
bronze_parts, silver_parts, gold_parts = [], [], []
oid = 1
for di, d in enumerate(DAYS):
    n = int(args.base_orders * rng.uniform(0.93, 1.07))
    if di == I_SPIKE: n = int(n * 1.8)
    o = pd.DataFrame({"order_id": [f"O{oid + i:08d}" for i in range(n)]}); oid += n
    o["customer_id"] = rng.choice(cust_ids, n)
    od = rng.integers(0, 2, n)
    o["order_date"] = [(d - dt.timedelta(days=int(x))).isoformat() for x in od]
    o["ship_date"] = [(d - dt.timedelta(days=int(x)) + dt.timedelta(days=int(s))).isoformat() for x, s in zip(od, rng.integers(1, 6, n))]
    amt = np.clip(rng.lognormal(np.log(2200), 0.6, n), 50, 90000)
    if di == I_SPIKE: amt = amt * 1.15
    o["amount"] = np.round(amt, 2)
    o["quantity"] = rng.integers(1, 11, n)
    o["discount_pct"] = rng.choice([0, 0, 5, 10, 10, 15, 20, 25], n)
    o["status"] = rng.choice(["Open", "Closed", "Cancelled"], n, p=[.4, .5, .1])
    o["country_code"] = rng.choice(["IN", "US", "UK", "AE", "SG"], n, p=[.88, .04, .03, .03, .02])
    o["payment_mode"] = rng.choice(["UPI", "Card", "NetBanking", "COD"], n, p=[.45, .3, .15, .1])
    o["load_date"] = d.isoformat()
    o["load_ts"] = [pd.Timestamp(d.isoformat() + " 05:00:00") + pd.Timedelta(minutes=int(m)) for m in rng.integers(0, 50, n)]

    used = np.array([], dtype=int)
    def take(k):
        global used
        idx = pick(n, k, used); used = np.concatenate([used, idx]); return idx
    # continuous Warning-level defects (exact counts)
    i_neg = take(round(.003 * n)); o.loc[i_neg, "amount"] = -o.loc[i_neg, "amount"]
    i_st = take(round(.004 * n)); o.loc[i_st, "status"] = rng.choice(["Shipped??", "OPEN", "Closd", "N/A"], len(i_st))
    i_cc = take(round(.003 * n)); o.loc[i_cc, "country_code"] = rng.choice(["XX", "ZZ"], len(i_cc))
    i_sh = take(round(.004 * n))
    for i in i_sh:
        od_ = dt.date.fromisoformat(o.at[i, "order_date"]); o.at[i, "ship_date"] = (od_ - dt.timedelta(days=int(rng.integers(1, 4)))).isoformat()
    i_dc = take(round(.003 * n)); o.loc[i_dc, "discount_pct"] = rng.integers(35, 61, len(i_dc))
    note("bronze.sales_orders", "negative_amount", d, len(i_neg)); note("bronze.sales_orders", "invalid_status", d, len(i_st))
    note("bronze.sales_orders", "invalid_country_code", d, len(i_cc)); note("bronze.sales_orders", "ship_before_order", d, len(i_sh))
    note("bronze.sales_orders", "discount_over_30", d, len(i_dc))
    # null order_id (dropped by Silver ETL)
    i_nid = take(max(1, round(.001 * n))); o.loc[i_nid, "order_id"] = None
    note("bronze.sales_orders", "null_order_id", d, len(i_nid))
    # incident: null customer spike + key duplicates with different payload
    key_dups = pd.DataFrame()
    if di == I_NULL:
        i_nc = take(round(.04 * n)); o.loc[i_nc, "customer_id"] = None; note("bronze.sales_orders", "null_customer_id (INCIDENT)", d, len(i_nc))
        src = o.loc[pick(n, round(.012 * n), used)].copy()
        src["amount"] = np.round(src["amount"] * 1.01, 2); src["load_ts"] = src["load_ts"] + pd.Timedelta(minutes=55)
        key_dups = src; note("bronze.sales_orders", "duplicate_order_id_diff_payload (INCIDENT)", d, len(src))
    # incident: orphan customers (late-arriving customer master)
    if di == I_PARTIAL:
        i_or = take(30); o.loc[i_or, "customer_id"] = [f"C9{900000 + k:06d}" for k in range(len(i_or))]
        note("bronze.sales_orders", "orphan_customer_id (INCIDENT)", d, len(i_or))
    # exact duplicates (ingest retries) - Silver ETL removes them
    exact = o.loc[pick(n, round(.004 * n), used)].copy(); note("bronze.sales_orders", "exact_duplicate_rows", d, len(exact))
    bronze_d = pd.concat([o, key_dups, exact], ignore_index=True)
    bronze_parts.append(bronze_d)

    # Silver ETL: drop null order_id, drop exact duplicates; incident: partial load
    s = bronze_d[bronze_d.order_id.notna()].drop_duplicates()
    if di == I_PARTIAL:
        keep = int(len(s) * .62); note("silver.sales_orders", "partial_load_rows_missing (INCIDENT)", d, len(s) - keep)
        s = s.sample(n=keep, random_state=1).sort_values("order_id", kind="stable")
    s = s.copy(); s["load_ts"] = pd.to_datetime(s["load_ts"]) + pd.Timedelta(hours=1)
    silver_parts.append(s)

    # Gold: drop null customer + key duplicates, add keys
    g = s[s.customer_id.notna()].drop_duplicates(subset="order_id", keep="first").copy()
    g["load_ts"] = pd.to_datetime(g["load_ts"]) + pd.Timedelta(hours=1)
    gold_parts.append(g)

bronze = pd.concat(bronze_parts, ignore_index=True)
silver = pd.concat(silver_parts, ignore_index=True)
gold = pd.concat(gold_parts, ignore_index=True)
cols = ["order_id", "customer_id", "order_date", "ship_date", "amount", "quantity", "discount_pct",
        "status", "country_code", "payment_mode", "load_date", "load_ts"]
bronze[cols].sample(frac=1, random_state=3).sort_values(["load_date", "load_ts"], kind="stable").to_csv(f"{SRC}/bronze_sales_orders.csv", index=False)
silver[cols].to_csv(f"{SRC}/silver_sales_orders.csv", index=False)
fact = pd.DataFrame({
    "sales_key": np.arange(1, len(gold) + 1), "order_id": gold.order_id.values, "customer_key": gold.customer_id.values,
    "order_date": gold.order_date.values, "gross_amount": gold.amount.values,
    "net_amount": np.round(gold.amount.values * (1 - gold.discount_pct.values / 100), 2),
    "quantity": gold.quantity.values, "country_code": gold.country_code.values,
    "load_date": gold.load_date.values, "load_ts": gold.load_ts.values})
fact.to_csv(f"{SRC}/fact_sales.csv", index=False)

# --------------------------------------------------------------------- config: dq_dataset
ds = pd.DataFrame([
    ("bronze.sales_orders", "lh_dq", "dbo", "bronze_sales_orders", "Bronze", "Sales", "order_id", "sales.ops@example.com", 24, "load_date", "", True),
    ("silver.sales_orders", "lh_dq", "dbo", "silver_sales_orders", "Silver", "Sales", "order_id", "sales.ops@example.com", 24, "load_date", "", True),
    ("gold.fact_sales", "lh_dq", "dbo", "fact_sales", "Gold", "Sales", "sales_key", "finance.data@example.com", 24, "load_date", "", True),
    ("gold.dim_customer", "lh_dq", "dbo", "dim_customer", "Gold", "Customer", "customer_id", "crm.owner@example.com", 168, "", "customer_name,email,phone,pan,gstin", True),
    ("ref.country", "lh_dq", "dbo", "ref_country", "Reference", "Master Data", "country_code", "mdm.team@example.com", 720, "", "", True),
], columns=["dataset_id", "lakehouse", "schema_name", "table_name", "layer", "domain", "primary_key", "owner_email",
            "sla_hours", "load_date_column", "pii_columns", "is_active"])
ds.to_csv(f"{CFG}/dq_dataset.csv", index=False)

# --------------------------------------------------------------------- config: dq_rule
ORD_TYPES = {"order_id": "string", "customer_id": "string", "order_date": "date", "ship_date": "date", "amount": "decimal(12,2)",
             "quantity": "int", "discount_pct": "int", "status": "string", "country_code": "string", "payment_mode": "string",
             "load_date": "date", "load_ts": "timestamp"}
FACT_TYPES = {"sales_key": "bigint", "order_id": "string", "customer_key": "string", "order_date": "date", "gross_amount": "decimal(12,2)",
              "net_amount": "decimal(12,2)", "quantity": "int", "country_code": "string", "load_date": "date", "load_ts": "timestamp"}
W = {"Critical": 3, "Warning": 2, "Info": 1}
R = []
def rule(rid, dsid, col, dim, ct, params, thr, sev, desc):
    R.append((rid, dsid, col, dim, ct, json.dumps(params), thr, sev, W[sev], True, desc, 1, "synthetic_seed", "2026-11-20 00:00:00"))
VOL = {"date_col": "load_date", "window": 7, "pct": 20}
# Bronze (Section 6.1 step 2: schema, volume, freshness, row-count + light key checks)
b = "bronze.sales_orders"
rule("R-BRZ-001", b, "order_id", "Completeness", "not_null", {}, 99.5, "Warning", "Order id must be present")
rule("R-BRZ-002", b, None, "Uniqueness", "duplicate_rows", {}, 99.0, "Warning", "No exact duplicate rows (ingest retries)")
rule("R-BRZ-003", b, None, "Schema", "schema_drift", {"expected": ORD_TYPES}, 100, "Critical", "Schema must match registered schema")
rule("R-BRZ-004", b, None, "Completeness", "row_count_min", {"min": 1}, 100, "Critical", "Daily load must contain rows")
rule("R-BRZ-005", b, "load_ts", "Timeliness", "freshness", {"sla_hours": 24}, 100, "Critical", "Latest load within SLA")
rule("R-BRZ-006", b, None, "Volume", "volume_change", VOL, 100, "Warning", "Daily rows within +/-20% of 7-day average")
# Silver
s = "silver.sales_orders"
rule("R-SLV-001", s, "order_id", "Completeness", "not_null", {}, 100, "Critical", "Order id mandatory")
rule("R-SLV-002", s, "customer_id", "Completeness", "not_null", {}, 100, "Critical", "Customer id mandatory")
rule("R-SLV-003", s, "order_id", "Uniqueness", "unique", {}, 100, "Critical", "Order id must be unique")
rule("R-SLV-004", s, "customer_id", "Referential integrity", "foreign_key", {"ref_dataset": "gold.dim_customer", "ref_column": "customer_id"}, 100, "Critical", "Customer must exist in dim_customer")
rule("R-SLV-005", s, "amount", "Validity", "data_type", {"type": "decimal(12,2)"}, 100, "Critical", "Amount castable to decimal")
rule("R-SLV-006", s, "amount", "Validity", "range", {"min": 0.01, "max": 1000000}, 99.5, "Warning", "Amount > 0")
rule("R-SLV-007", s, "quantity", "Validity", "range", {"min": 1, "max": 1000}, 99.5, "Warning", "Quantity between 1 and 1000")
rule("R-SLV-008", s, "status", "Validity", "allowed_values", {"values": ["Open", "Closed", "Cancelled"]}, 99.5, "Warning", "Status in agreed list")
rule("R-SLV-009", s, "country_code", "Accuracy", "reference_match", {"ref_dataset": "ref.country", "ref_column": "country_code"}, 100, "Warning", "Country exists in reference table")
rule("R-SLV-010", s, None, "Consistency", "cross_column", {"expr": "ship_date >= order_date"}, 99.5, "Warning", "Ship date not before order date")
rule("R-SLV-011", s, None, "Business rule", "custom_sql", {"expr": "discount_pct <= 30"}, 100, "Warning", "Discount capped at 30%")
rule("R-SLV-012", s, "payment_mode", "Validity", "allowed_values", {"values": ["UPI", "Card", "NetBanking", "COD"]}, 100, "Warning", "Payment mode in agreed list")
rule("R-SLV-013", s, "load_ts", "Timeliness", "freshness", {"sla_hours": 24}, 100, "Critical", "Latest load within SLA")
rule("R-SLV-014", s, None, "Completeness", "row_count_min", {"min": 1}, 100, "Critical", "Daily load must contain rows")
rule("R-SLV-015", s, None, "Volume", "volume_change", VOL, 100, "Warning", "Daily rows within +/-20% of 7-day average")
rule("R-SLV-016", s, None, "Reconciliation", "recon_count", {"source_dataset": "bronze.sales_orders", "tolerance_pct": 1.0}, 100, "Critical", "Silver vs Bronze row count (1% tolerance for ETL rejects)")
rule("R-SLV-017", s, None, "Schema", "schema_drift", {"expected": ORD_TYPES}, 100, "Critical", "Schema must match registered schema")
rule("R-SLV-018", s, None, "Statistical", "anomaly_zscore", {"date_col": "load_date", "metric_col": "amount", "agg": "avg", "window": 7, "z": 3}, 100, "Info", "Daily average order value z-score <= 3")
# Gold fact
g_ = "gold.fact_sales"
rule("R-GLD-001", g_, "sales_key", "Completeness", "not_null", {}, 100, "Critical", "Sales key mandatory")
rule("R-GLD-002", g_, "sales_key", "Uniqueness", "unique", {}, 100, "Critical", "Sales key unique")
rule("R-GLD-003", g_, "order_id", "Uniqueness", "unique", {}, 100, "Critical", "One fact row per order")
rule("R-GLD-004", g_, "customer_key", "Referential integrity", "foreign_key", {"ref_dataset": "gold.dim_customer", "ref_column": "customer_id"}, 100, "Critical", "Customer key must exist in dim_customer")
rule("R-GLD-005", g_, "gross_amount", "Validity", "range", {"min": 0.01, "max": 1000000}, 99.5, "Warning", "Gross amount > 0")
rule("R-GLD-006", g_, None, "Consistency", "cross_column", {"expr": "net_amount <= gross_amount"}, 99.5, "Warning", "Net not above gross")
rule("R-GLD-007", g_, None, "Reconciliation", "recon_count", {"source_dataset": "silver.sales_orders", "tolerance_pct": 1.0}, 100, "Critical", "Gold vs Silver row count")
rule("R-GLD-008", g_, "gross_amount", "Reconciliation", "recon_sum", {"source_dataset": "silver.sales_orders", "source_column": "amount", "tolerance_pct": 0.5}, 100, "Critical", "Gold gross amount vs Silver amount")
rule("R-GLD-009", g_, "load_ts", "Timeliness", "freshness", {"sla_hours": 24}, 100, "Critical", "Latest load within SLA")
rule("R-GLD-010", g_, None, "Completeness", "row_count_min", {"min": 1}, 100, "Critical", "Daily load must contain rows")
rule("R-GLD-011", g_, None, "Volume", "volume_change", VOL, 100, "Warning", "Daily rows within +/-20% of 7-day average")
rule("R-GLD-012", g_, None, "Schema", "schema_drift", {"expected": FACT_TYPES}, 100, "Critical", "Schema must match registered schema")
rule("R-GLD-013", g_, None, "Statistical", "anomaly_zscore", {"date_col": "load_date", "metric_col": "gross_amount", "agg": "avg", "window": 7, "z": 3}, 100, "Info", "Daily average gross amount z-score <= 3")
# dim_customer
c = "gold.dim_customer"
rule("R-CUS-001", c, "customer_id", "Completeness", "not_null", {}, 100, "Critical", "Customer id mandatory")
rule("R-CUS-002", c, "customer_id", "Uniqueness", "unique", {}, 100, "Critical", "Customer id unique")
rule("R-CUS-003", c, "customer_name", "Completeness", "not_null", {}, 100, "Warning", "Customer name present")
rule("R-CUS-004", c, "email", "Validity", "regex", {"pattern": r"^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$"}, 99.0, "Warning", "Valid email format")
rule("R-CUS-005", c, "phone", "Validity", "regex", {"pattern": r"^\+[0-9]{11,13}$"}, 99.0, "Warning", "Valid phone format")
rule("R-CUS-006", c, "pan", "Validity", "regex", {"pattern": r"^[A-Z]{5}[0-9]{4}[A-Z]$"}, 99.0, "Warning", "Valid PAN format")
rule("R-CUS-007", c, "gstin", "Validity", "regex", {"pattern": r"^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$"}, 99.0, "Warning", "Valid GSTIN format")
rule("R-CUS-008", c, "pin_code", "Validity", "regex", {"pattern": r"^[1-9][0-9]{5}$"}, 99.0, "Warning", "Valid PIN code")
rule("R-CUS-009", c, "country_code", "Accuracy", "reference_match", {"ref_dataset": "ref.country", "ref_column": "country_code"}, 100, "Warning", "Country exists in reference table")
rule("R-CUS-010", c, "segment", "Validity", "allowed_values", {"values": ["Consumer", "SMB", "Enterprise"]}, 100, "Warning", "Segment in agreed list")
rule("R-CUS-011", c, None, "Consistency", "custom_sql", {"expr": "created_date <= current_date()"}, 100, "Warning", "Created date not in the future")
rule("R-CUS-012", c, "load_ts", "Timeliness", "freshness", {"sla_hours": 168}, 100, "Critical", "Customer master refreshed within 7 days")
rule("R-CUS-013", c, None, "Completeness", "row_count_min", {"min": 1}, 100, "Critical", "Customer table not empty")
# ref country
rf = "ref.country"
rule("R-REF-001", rf, "country_code", "Completeness", "not_null", {}, 100, "Critical", "Country code mandatory")
rule("R-REF-002", rf, "country_code", "Uniqueness", "unique", {}, 100, "Critical", "Country code unique")
rule("R-REF-003", rf, None, "Completeness", "row_count_min", {"min": 5}, 100, "Critical", "Reference list not truncated")
pd.DataFrame(R, columns=["rule_id", "dataset_id", "column_name", "dimension", "check_type", "params_json", "threshold_pct", "severity",
                         "weight", "is_active", "description", "version", "modified_by", "modified_at"]).to_csv(f"{CFG}/dq_rule.csv", index=False)

# --------------------------------------------------------------------- catalogue (Section 3 of the design document)
CAT = [
 ("Completeness", "not_null", "row", "Null/blank % in a column", '{}', "100% pass", "Critical"),
 ("Completeness", "row_count_min", "table", "Expected records arrived", '{"min":1}', ">= 1 row", "Critical"),
 ("Uniqueness", "unique", "row", "Duplicate primary/business keys (comma-separated columns allowed)", '{}', "100% pass", "Critical"),
 ("Uniqueness", "duplicate_rows", "row", "Exact duplicate records (full-row hash)", '{"exclude":["load_ts"]}', "100% pass", "Warning"),
 ("Validity", "data_type", "row", "Value castable to expected type", '{"type":"decimal(12,2)"}', "100% pass", "Critical"),
 ("Validity", "regex", "row", "Format / pattern", '{"pattern":"^[A-Z]{5}[0-9]{4}[A-Z]$"}', ">= 99%", "Warning"),
 ("Validity", "allowed_values", "row", "Value in a list", '{"values":["Open","Closed"]}', "100% pass", "Warning"),
 ("Validity", "range", "row", "Min/max bounds", '{"min":0,"max":120}', ">= 99.5%", "Warning"),
 ("Accuracy", "reference_match", "row", "Value exists in master/reference table", '{"ref_dataset":"ref.country","ref_column":"country_code"}', "100% pass", "Warning"),
 ("Consistency", "cross_column", "row", "Logical rule across columns", '{"expr":"end_date >= start_date"}', "100% pass", "Warning"),
 ("Referential integrity", "foreign_key", "row", "Orphan keys vs parent table", '{"ref_dataset":"gold.dim_customer","ref_column":"customer_id"}', "100% pass", "Critical"),
 ("Timeliness", "freshness", "table", "Latest load/event time within SLA", '{"sla_hours":24}', "Within SLA", "Critical"),
 ("Volume", "volume_change", "table", "Row count vs previous N-day average", '{"date_col":"load_date","window":7,"pct":20}', "+/-20%", "Warning"),
 ("Schema", "schema_drift", "table", "Columns added/removed, type changes vs registered schema", '{"expected":{"col":"type"}}', "No change", "Critical"),
 ("Reconciliation", "recon_count", "table", "Source vs target row counts", '{"source_dataset":"bronze.x","tolerance_pct":0}', "0 variance", "Critical"),
 ("Reconciliation", "recon_sum", "table", "Source vs target totals", '{"source_dataset":"silver.x","source_column":"amount","tolerance_pct":0}', "0 variance", "Critical"),
 ("Statistical", "anomaly_zscore", "table", "Daily metric shift vs previous N days (z-score)", '{"date_col":"load_date","metric_col":"amount","agg":"avg","window":7,"z":3}', "z <= 3", "Info"),
 ("Business rule", "custom_sql", "row", "Any SQL predicate that must hold", '{"expr":"discount_pct <= 30"}', "100% pass", "Configurable"),
]
pd.DataFrame(CAT, columns=["dimension", "check_type", "level", "description", "params_example", "default_threshold", "default_severity"]
             ).to_csv(f"{CFG}/dq_check_catalogue.csv", index=False)

# --------------------------------------------------------------------- Step-1 deliverable: pilot scope
pd.DataFrame([
 ("bronze.sales_orders", "Bronze", "Sales Ops", "sales.ops@example.com", "Raw daily order feed; schema/volume/freshness gate", "6", "Daily 05:00"),
 ("silver.sales_orders", "Silver", "Sales Ops", "sales.ops@example.com", "Cleansed orders; the promotion gate to Gold", "18", "Daily 06:00"),
 ("gold.fact_sales", "Gold", "Finance Data", "finance.data@example.com", "Reporting fact table; reconciliation to Silver", "13", "Daily 07:00"),
 ("gold.dim_customer", "Gold", "CRM", "crm.owner@example.com", "Customer master with Indian formats (PAN, GSTIN, PIN) and PII", "13", "Daily 04:00"),
 ("ref.country", "Reference", "Master Data", "mdm.team@example.com", "Reference list used by accuracy checks", "3", "Weekly"),
], columns=["dataset_id", "layer", "owner_team", "owner_email_synthetic", "why_in_pilot", "rules", "load_schedule"]
).to_csv(f"{CFG}/pilot_scope.csv", index=False)

pd.DataFrame(manifest, columns=["dataset_id", "defect", "load_date", "rows_planted"]).to_csv(f"{CFG}/defect_manifest.csv", index=False)

print("bronze", len(bronze), "silver", len(silver), "fact", len(fact), "customers", len(cust), "rules", len(R))
print("incident days:", {"null/dup spike": str(DAYS[I_NULL]), "partial load+orphans": str(DAYS[I_PARTIAL]), "volume spike": str(DAYS[I_SPIKE])})
