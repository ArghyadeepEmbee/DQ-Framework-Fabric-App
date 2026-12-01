import random, datetime as dt
from pyspark.sql import functions as F
random.seed(7)
LH = "lh_dq_demo2"
today = dt.date(2026, 11, 27)

def save(df, name):
    df.write.mode("overwrite").format("delta").saveAsTable(f"{LH}.dbo.{name}")
    print(name, spark.table(f"{LH}.dbo.{name}").count())

# customers: ~2% null emails, a few bad phone numbers, 5 duplicate ids
cust = []
for i in range(1, 801):
    cust.append((f"C{i:05d}", f"Customer {i}", None if i % 50 == 0 else f"user{i}@example.com",
                 "12345" if i % 97 == 0 else f"9{random.randint(100000000, 999999999)}",
                 random.choice(["IN", "IN", "IN", "US", "UK", "SG"]), today - dt.timedelta(days=random.randint(0, 400)),
                 dt.datetime(2026, 11, 27, 6, 0)))
cust += cust[10:15]  # duplicate keys
save(spark.createDataFrame(cust, "customer_id string, name string, email string, phone string, country_code string, signup_date date, load_ts timestamp"), "customers")

# products: negative prices, null category
prod = [(f"P{i:04d}", f"Product {i}", None if i % 40 == 0 else random.choice(["Hardware", "Software", "Services"]),
         -5.0 if i % 61 == 0 else round(random.uniform(10, 900), 2), dt.datetime(2026, 11, 27, 6, 0)) for i in range(1, 301)]
save(spark.createDataFrame(prod, "product_id string, name string, category string, unit_price double, load_ts timestamp"), "products")

# returns: some order ids that do not exist in orders, null reasons, odd statuses
ret = []
for i in range(1, 501):
    ret.append((f"R{i:05d}", f"SO{random.randint(100000, 100400) if i % 30 else 999999}", today - dt.timedelta(days=random.randint(0, 30)),
                None if i % 25 == 0 else random.choice(["Damaged", "Wrong item", "Late", "Other"]),
                round(random.uniform(5, 800), 2), random.choice(["Open", "Closed", "Closed", "Open", "Pending?"]), dt.datetime(2026, 11, 27, 6, 0)))
save(spark.createDataFrame(ret, "return_id string, order_id string, return_date date, reason string, refund_amount double, status string, load_ts timestamp"), "returns")

# targets: small reference-like table
tgt = [(m, r, float(random.randint(100, 900) * 10000)) for m in [f"2026-{k:02d}" for k in range(1, 13)] for r in ["N", "S", "E", "W"]]
save(spark.createDataFrame(tgt, "month string, region string, target_amount double"), "targets")
notebookutils.notebook.exit("lh_dq_demo2 tables created")
