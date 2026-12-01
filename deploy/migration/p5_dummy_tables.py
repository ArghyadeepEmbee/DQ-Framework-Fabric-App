import random, datetime as dt
random.seed(11)
SALES = "303a5057-f9d2-4294-bcf0-68195f2204a9"
LH = {"lh_sales": "d596839f-ff04-4463-a46c-6aff822ebf89", "lh_crm": "9b35d61b-3089-43fd-867d-1dbe46321aba"}
def p(lh, sch, t): return f"abfss://{SALES}@onelake.dfs.fabric.microsoft.com/{LH[lh]}/Tables/{sch}/{t}"
def save(df, lh, sch, t): df.write.mode("overwrite").format("delta").save(p(lh, sch, t)); print(lh, sch, t, spark.read.format("delta").load(p(lh, sch, t)).count())
today = dt.date(2026, 12, 1); ts = dt.datetime(2026, 12, 1, 6, 0)
leads = []
for i in range(1, 701):
    leads.append((f"L{i:05d}", f"Lead {i}", None if i % 45 == 0 else f"lead{i}@example.com", "12345" if i % 80 == 0 else f"9{random.randint(100000000, 999999999)}",
                  random.choice(["Web", "Referral", "Event", "Web", "Cold call", "UNKNOWN"]), today - dt.timedelta(days=random.randint(0, 200)), ts))
leads += leads[5:9]
save(spark.createDataFrame(leads, "lead_id string, name string, email string, phone string, source string, created_date date, load_ts timestamp"), "lh_crm", "silver", "leads")
prod = [(f"P{i:04d}", f"Product {i}", None if i % 40 == 0 else random.choice(["Hardware", "Software", "Services"]), -5.0 if i % 61 == 0 else round(random.uniform(10, 900), 2), ts) for i in range(1, 301)]
save(spark.createDataFrame(prod, "product_id string, name string, category string, unit_price double, load_ts timestamp"), "lh_sales", "silver", "products")
ret = [(f"R{i:05d}", f"O{random.randint(1, 4000):08d}" if i % 30 else "O99999999", today - dt.timedelta(days=random.randint(0, 30)), None if i % 25 == 0 else random.choice(["Damaged", "Wrong item", "Late"]), round(random.uniform(5, 800), 2), random.choice(["Open", "Closed", "Closed", "Pending?"]), ts) for i in range(1, 501)]
save(spark.createDataFrame(ret, "return_id string, order_id string, return_date date, reason string, refund_amount double, status string, load_ts timestamp"), "lh_sales", "silver", "returns")
notebookutils.notebook.exit("dummy tables created")
