import datetime as dt
import numpy as np, pandas as pd
from pyspark.sql import functions as F
from delta.tables import DeltaTable

def path_of(dataset_id):
    """OneLake path of a registered dataset. The registry (dq_dataset) says which workspace / lakehouse / schema / table it is."""
    r = spark.table("dq_dataset").where(F.col("dataset_id") == dataset_id).collect()
    if not r: raise ValueError(f"dataset not registered: {dataset_id}")
    r = r[0]
    if not (r["workspace_id"] and r["lakehouse_id"]): raise ValueError(f"{dataset_id} has no workspace_id / lakehouse_id in dq_dataset")
    return f"abfss://{r['workspace_id']}@onelake.dfs.fabric.microsoft.com/{r['lakehouse_id']}/Tables/{r['schema_name'] or 'dbo'}/{r['table_name']}"

def rd(dataset_id): return spark.read.format("delta").load(path_of(dataset_id))
LOAD_DATE = "__LOAD_DATE__"      # the day to add
SCENARIO  = "__SCENARIO__"       # "clean" = only Warning-level defects, "incident" = adds Critical defects
BASE_ORDERS = 1500

d = dt.date.fromisoformat(LOAD_DATE)
rng = np.random.default_rng(int(LOAD_DATE.replace("-", "")) + (7 if SCENARIO == "incident" else 0))

# 1. idempotent: remove this load date if it was added before (all other days are untouched)
for t in ("lh_sales.orders_incoming", "lh_sales.orders_validated", "lh_sales.sales_report"):
    DeltaTable.forPath(spark, path_of(t)).delete(f"load_date = '{LOAD_DATE}'")

cust_ids = np.array([r[0] for r in rd("lh_crm.customers").where("customer_id is not null").select("customer_id").collect()])
oid = int(rd("lh_sales.orders_incoming").agg(F.max("order_id")).collect()[0][0][1:]) + 1
skey = (rd("lh_sales.sales_report").agg(F.max("sales_key")).collect()[0][0] or 0) + 1

# 2. Incoming: raw feed with the usual small defects
n = int(BASE_ORDERS * rng.uniform(0.93, 1.07))
o = pd.DataFrame({"order_id": [f"O{oid + i:08d}" for i in range(n)]})
o["customer_id"] = rng.choice(cust_ids, n)
od = rng.integers(0, 2, n)
o["order_date"] = [(d - dt.timedelta(days=int(x))).isoformat() for x in od]
o["ship_date"] = [(d - dt.timedelta(days=int(x)) + dt.timedelta(days=int(s))).isoformat() for x, s in zip(od, rng.integers(1, 6, n))]
o["amount"] = np.round(np.clip(rng.lognormal(np.log(2200), 0.6, n), 50, 90000), 2)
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
    pool = np.setdiff1d(np.arange(n), used)
    idx = rng.choice(pool, size=min(k, len(pool)), replace=False)
    used = np.concatenate([used, idx]); return idx

i = take(round(.003 * n)); o.loc[i, "amount"] = -o.loc[i, "amount"]                                  # negative amount
i = take(round(.004 * n)); o.loc[i, "status"] = rng.choice(["Shipped??", "OPEN", "Closd", "N/A"], len(i))
i = take(round(.003 * n)); o.loc[i, "country_code"] = rng.choice(["XX", "ZZ"], len(i))
i = take(round(.004 * n))
for k in i:                                                                                          # ship before order
    o.at[k, "ship_date"] = (dt.date.fromisoformat(o.at[k, "order_date"]) - dt.timedelta(days=int(rng.integers(1, 4)))).isoformat()
i = take(round(.003 * n)); o.loc[i, "discount_pct"] = rng.integers(35, 61, len(i))                   # discount over 30
i = take(1); o.loc[i, "order_id"] = None                                                             # null id (Validated drops it)

key_dups = pd.DataFrame()
if SCENARIO == "incident":
    i = take(round(.04 * n)); o.loc[i, "customer_id"] = None                                         # null customer spike
    src = o.loc[take(round(.012 * n))].copy()                                                        # same order id, different payload
    src["amount"] = np.round(src["amount"] * 1.01, 2); src["load_ts"] = src["load_ts"] + pd.Timedelta(minutes=55)
    key_dups = src
exact = o.loc[rng.choice(np.setdiff1d(np.arange(n), used), size=round(.004 * n), replace=False)].copy()   # ingest retries
incoming = pd.concat([o, key_dups, exact], ignore_index=True)

# 3. Validated ETL stand-in: drop null ids and exact duplicates, +1h; Sales report: drop null customers and key duplicates, +1h
validated = incoming[incoming.order_id.notna()].drop_duplicates().copy()
validated["load_ts"] = pd.to_datetime(validated["load_ts"]) + pd.Timedelta(hours=1)
g = validated[validated.customer_id.notna()].drop_duplicates(subset="order_id", keep="first").copy()
g["load_ts"] = pd.to_datetime(g["load_ts"]) + pd.Timedelta(hours=1)
fact = pd.DataFrame({
    "sales_key": np.arange(skey, skey + len(g)), "order_id": g.order_id.values, "customer_key": g.customer_id.values,
    "order_date": g.order_date.values, "gross_amount": g.amount.values,
    "net_amount": np.round(g.amount.values * (1 - g.discount_pct.values / 100), 2),
    "quantity": g.quantity.values, "country_code": g.country_code.values,
    "load_date": g.load_date.values, "load_ts": g.load_ts.values})

# 4. append, casting every column to the existing table's type
def append(pdf, table):
    pdf = pdf.astype(object).where(pdf.notna(), None)
    for c in pdf.columns: pdf[c] = pdf[c].map(lambda v: None if v is None else str(v))
    target = rd(table)
    df = spark.createDataFrame(pdf.values.tolist(), schema=", ".join(f"{c} string" for c in pdf.columns))
    df.select(*[F.col(f.name).cast(f.dataType) for f in target.schema]).write.mode("append").format("delta").save(path_of(table))

append(incoming, "lh_sales.orders_incoming"); append(validated, "lh_sales.orders_validated"); append(fact, "lh_sales.sales_report")
msg = f"{LOAD_DATE} [{SCENARIO}] added: incoming {len(incoming)}, validated {len(validated)}, fact {len(fact)}"
print(msg)
notebookutils.notebook.exit(msg)
