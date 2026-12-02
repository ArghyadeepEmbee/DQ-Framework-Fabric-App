# Demo data for the DQ console (v3): plain business tables in two lakehouses of the DQ-Sales workspace. No layers.
#   lh_retail    : customers, products, orders
#   lh_marketing : leads, countries
# Defects are planted ON PURPOSE so every check type in the demo has something to find. See comments per table.
# __WS__ / __RETAIL__ / __MKT__ are replaced with real ids before the notebook runs.
import random, datetime as dt
random.seed(11)
WS, RETAIL, MKT = "__WS__", "__RETAIL__", "__MKT__"
NOW = dt.datetime.utcnow().replace(microsecond=0)

def save(lh, name, df):
    path = f"abfss://{WS}@onelake.dfs.fabric.microsoft.com/{lh}/Tables/dbo/{name}"
    df.write.mode("overwrite").option("overwriteSchema", "true").format("delta").save(path)
    print(name, spark.read.format("delta").load(path).count())

COUNTRIES = [("IN", "India"), ("US", "United States"), ("UK", "United Kingdom"), ("SG", "Singapore"), ("DE", "Germany"),
             ("FR", "France"), ("AU", "Australia"), ("JP", "Japan"), ("CA", "Canada"), ("AE", "United Arab Emirates"),
             ("NL", "Netherlands"), ("SE", "Sweden"), ("CH", "Switzerland"), ("BR", "Brazil"), ("ZA", "South Africa")]
USED = ["IN", "IN", "IN", "US", "UK", "SG", "DE", "FR"]

# ---- countries (clean on purpose: this dataset should always pass)
save(MKT, "countries", spark.createDataFrame(COUNTRIES, "country_code string, country_name string"))

# ---- customers: 600 customers + planted defects
#      every 50th has no email (12) | every 40th has a bad phone (15) | 3 have an unknown country 'XX' | 4 customer ids appear twice
cust = []
for i in range(1, 601):
    cust.append((f"C{i:04d}", f"Customer {i}", None if i % 50 == 0 else f"customer{i}@example.com",
                 "12345" if i % 40 == 0 else f"9{random.randint(100000000, 999999999)}",
                 "XX" if i in (101, 202, 303) else random.choice(USED),
                 (NOW - dt.timedelta(days=random.randint(0, 700))).date(), NOW))
cust += [cust[k] for k in (20, 21, 22, 23)]
save(RETAIL, "customers", spark.createDataFrame(cust, "customer_id string, name string, email string, phone string, country_code string, signup_date date, load_ts timestamp"))

# ---- products: 200 products + planted defects: 4 negative prices, 5 with category 'Misc'
prod = []
for i in range(1, 201):
    prod.append((f"P{i:04d}", f"Product {i}", "Misc" if i % 40 == 0 else random.choice(["Hardware", "Software", "Services"]),
                 -9.99 if i % 50 == 0 else round(random.uniform(10, 900), 2), NOW))
save(RETAIL, "products", spark.createDataFrame(prod, "product_id string, name string, category string, unit_price double, load_ts timestamp"))

# ---- orders: 7 load dates. Six days are CLEAN, 30 Nov is the BAD day:
#      6% of that day's orders point to a customer that does not exist, 4% have a negative amount, 3% have an invalid status.
cust_ids = [f"C{i:04d}" for i in range(1, 601)]
prod_ids = [f"P{i:04d}" for i in range(1, 201)]
days = [dt.date(2026, 11, 26) + dt.timedelta(days=k) for k in range(7)]       # 26 Nov .. 2 Dec
BAD_DAY = dt.date(2026, 11, 30)
orders, n = [], 0
for d in days:
    for _ in range(430):
        n += 1
        cid, amt, status = random.choice(cust_ids), round(random.uniform(20, 900), 2), random.choice(["Placed", "Shipped", "Delivered", "Delivered", "Cancelled"])
        if d == BAD_DAY:
            r = random.random()
            if r < 0.06: cid = f"C9{random.randint(100, 999)}"
            elif r < 0.10: amt = -abs(amt)
            elif r < 0.13: status = "Unknown"
        orders.append((f"SO{n:06d}", cid, random.choice(prod_ids), random.randint(1, 5), amt, status, d, dt.datetime.combine(d, dt.time(6, 0))))
save(RETAIL, "orders", spark.createDataFrame(orders, "order_id string, customer_id string, product_id string, quantity int, amount double, status string, load_date date, load_ts timestamp"))

# ---- leads: 300 leads + planted defects: 10 without email, 4 with source 'Unknown', 5 with score above 100
leads = []
for i in range(1, 301):
    leads.append((f"L{i:04d}", None if i % 30 == 0 else f"lead{i}@example.com", "Unknown" if i % 75 == 0 else random.choice(["Web", "Referral", "Event", "Ads"]),
                  150 if i % 60 == 0 else random.randint(0, 100), (NOW - dt.timedelta(days=random.randint(0, 90))).date(), NOW))
save(MKT, "leads", spark.createDataFrame(leads, "lead_id string, email string, source string, score int, created_date date, load_ts timestamp"))
