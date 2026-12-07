"""Synthetic sales data for lh_sales (DQ-Sales): five CSV files with realistic Indian retail data and a few deliberate
data-quality defects in the raw files (so the Bronze/Silver/Gold checks have something to find).

    python generate_sales_csv.py <out_dir>        # deterministic (fixed seed)

geography_master.csv   ~60 cities          customer_master.csv   2,000 customers
product_master.csv     300 products        fact_online_sales.csv / fact_offline_sales.csv   30 days of orders
"""
import csv, random, sys, datetime as dt
from pathlib import Path

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else ".")
OUT.mkdir(parents=True, exist_ok=True)
rng = random.Random(20261206)
END = dt.date(2026, 12, 6)
DAYS = [END - dt.timedelta(days=i) for i in range(29, -1, -1)]          # 30 load days, oldest first

def write(name, header, rows):
    with open(OUT / name, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f); w.writerow(header); w.writerows(rows)
    print(f"{name}: {len(rows)} rows")

def ts(day, h0=5, h1=7):
    return dt.datetime.combine(day, dt.time(rng.randint(h0, h1 - 1), rng.randint(0, 59), rng.randint(0, 59))).strftime("%Y-%m-%d %H:%M:%S")

# ------------------------------------------------------------------ geography master
CITIES = [  # city, state, state code, region, pin prefix
    ("Mumbai", "Maharashtra", "MH", "West", "400"), ("Pune", "Maharashtra", "MH", "West", "411"), ("Nagpur", "Maharashtra", "MH", "West", "440"),
    ("Ahmedabad", "Gujarat", "GJ", "West", "380"), ("Surat", "Gujarat", "GJ", "West", "395"), ("Vadodara", "Gujarat", "GJ", "West", "390"),
    ("Jaipur", "Rajasthan", "RJ", "North", "302"), ("Udaipur", "Rajasthan", "RJ", "North", "313"), ("Delhi", "Delhi", "DL", "North", "110"),
    ("Gurugram", "Haryana", "HR", "North", "122"), ("Faridabad", "Haryana", "HR", "North", "121"), ("Chandigarh", "Chandigarh", "CH", "North", "160"),
    ("Lucknow", "Uttar Pradesh", "UP", "North", "226"), ("Noida", "Uttar Pradesh", "UP", "North", "201"), ("Kanpur", "Uttar Pradesh", "UP", "North", "208"),
    ("Varanasi", "Uttar Pradesh", "UP", "North", "221"), ("Dehradun", "Uttarakhand", "UK", "North", "248"), ("Amritsar", "Punjab", "PB", "North", "143"),
    ("Ludhiana", "Punjab", "PB", "North", "141"), ("Bengaluru", "Karnataka", "KA", "South", "560"), ("Mysuru", "Karnataka", "KA", "South", "570"),
    ("Mangaluru", "Karnataka", "KA", "South", "575"), ("Chennai", "Tamil Nadu", "TN", "South", "600"), ("Coimbatore", "Tamil Nadu", "TN", "South", "641"),
    ("Madurai", "Tamil Nadu", "TN", "South", "625"), ("Hyderabad", "Telangana", "TS", "South", "500"), ("Warangal", "Telangana", "TS", "South", "506"),
    ("Visakhapatnam", "Andhra Pradesh", "AP", "South", "530"), ("Vijayawada", "Andhra Pradesh", "AP", "South", "520"), ("Kochi", "Kerala", "KL", "South", "682"),
    ("Thiruvananthapuram", "Kerala", "KL", "South", "695"), ("Kozhikode", "Kerala", "KL", "South", "673"), ("Kolkata", "West Bengal", "WB", "East", "700"),
    ("Siliguri", "West Bengal", "WB", "East", "734"), ("Durgapur", "West Bengal", "WB", "East", "713"), ("Bhubaneswar", "Odisha", "OD", "East", "751"),
    ("Cuttack", "Odisha", "OD", "East", "753"), ("Patna", "Bihar", "BR", "East", "800"), ("Ranchi", "Jharkhand", "JH", "East", "834"),
    ("Jamshedpur", "Jharkhand", "JH", "East", "831"), ("Guwahati", "Assam", "AS", "North East", "781"), ("Shillong", "Meghalaya", "ML", "North East", "793"),
    ("Imphal", "Manipur", "MN", "North East", "795"), ("Agartala", "Tripura", "TR", "North East", "799"), ("Bhopal", "Madhya Pradesh", "MP", "Central", "462"),
    ("Indore", "Madhya Pradesh", "MP", "Central", "452"), ("Gwalior", "Madhya Pradesh", "MP", "Central", "474"), ("Raipur", "Chhattisgarh", "CG", "Central", "492"),
    ("Goa", "Goa", "GA", "West", "403"), ("Nashik", "Maharashtra", "MH", "West", "422"), ("Aurangabad", "Maharashtra", "MH", "West", "431"),
    ("Rajkot", "Gujarat", "GJ", "West", "360"), ("Jodhpur", "Rajasthan", "RJ", "North", "342"), ("Srinagar", "Jammu and Kashmir", "JK", "North", "190"),
    ("Jammu", "Jammu and Kashmir", "JK", "North", "180"), ("Shimla", "Himachal Pradesh", "HP", "North", "171"), ("Puducherry", "Puducherry", "PY", "South", "605"),
    ("Tirupati", "Andhra Pradesh", "AP", "South", "517"), ("Hubballi", "Karnataka", "KA", "South", "580"), ("Allahabad", "Uttar Pradesh", "UP", "North", "211"),
]
geo = []
for i, (city, state, code, region, pin) in enumerate(CITIES, 1):
    geo.append([f"G{i:03d}", city, state, code, region, "India", f"{pin}{rng.randint(1, 99):03d}", "2026-11-01 05:00:00"])
geo[7][3] = geo[7][3].lower()                       # defect: lower-case state code
geo[12][6] = "22601"                                # defect: 5-digit PIN code
geo[20][1] = f"  {geo[20][1]} "                     # defect: spaces around the city name
geo.append(list(geo[3]))                            # defect: duplicate row
write("geography_master.csv", ["geography_id", "city", "state", "state_code", "region", "country", "pin_code", "load_ts"], geo)
geo_ids = [g[0] for g in geo[:len(CITIES)]]

# ------------------------------------------------------------------ customer master
FIRST = ["Aarav", "Vivaan", "Aditya", "Vihaan", "Arjun", "Sai", "Reyansh", "Krishna", "Ishaan", "Rohan", "Ananya", "Diya", "Aadhya", "Saanvi",
         "Pari", "Myra", "Anika", "Kavya", "Riya", "Priya", "Neha", "Pooja", "Rahul", "Amit", "Suresh", "Ramesh", "Deepak", "Sneha", "Meera", "Lakshmi",
         "Karthik", "Vikram", "Manish", "Nikhil", "Arnav", "Tanvi", "Shreya", "Ishita", "Rakesh", "Sunita"]
LAST = ["Sharma", "Verma", "Gupta", "Singh", "Kumar", "Patel", "Shah", "Reddy", "Rao", "Nair", "Iyer", "Menon", "Das", "Banerjee", "Chatterjee",
        "Mukherjee", "Joshi", "Kulkarni", "Deshpande", "Mehta", "Agarwal", "Bansal", "Chopra", "Kapoor", "Malhotra", "Pillai", "Naidu", "Bose", "Ghosh", "Saxena"]
SEGMENTS = ["Retail", "Retail", "Retail", "SMB", "Corporate"]
L = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
cust = []
for i in range(1, 2001):
    fn, ln = rng.choice(FIRST), rng.choice(LAST)
    pan = "".join(rng.choice(L) for _ in range(3)) + "P" + ln[0].upper() + f"{rng.randint(0, 9999):04d}" + rng.choice(L)
    reg = END - dt.timedelta(days=rng.randint(40, 1500))
    dob = dt.date(rng.randint(1960, 2004), rng.randint(1, 12), rng.randint(1, 28))
    cust.append([f"C{i:05d}", f"{fn} {ln}", f"{fn.lower()}.{ln.lower()}{rng.randint(1, 999)}@{rng.choice(['gmail.com', 'yahoo.co.in', 'outlook.com', 'rediffmail.com'])}",
                 f"{rng.choice('6789')}{rng.randint(0, 999999999):09d}", pan, f"{rng.randint(2, 9)}{rng.randint(0, 99999999999):011d}",
                 rng.choice(["M", "F"]), dob.isoformat(), rng.choice(geo_ids), rng.choice(SEGMENTS), reg.isoformat(), "true", ts(reg)])
def hit(rows, share): return rng.sample(range(len(rows)), max(1, int(len(rows) * share)))
for k in hit(cust, .01): cust[k][2] = cust[k][2].replace("@", "")                       # bad email
for k in hit(cust, .01): cust[k][3] = "+91-" + cust[k][3][:5] + " " + cust[k][3][5:]     # phone with formatting
for k in hit(cust, .005): cust[k][3] = cust[k][3][:8]                                     # 8-digit phone
for k in hit(cust, .005): cust[k][4] = cust[k][4].lower()                                 # lower-case PAN
for k in hit(cust, .005): cust[k][5] = cust[k][5][:10]                                    # short Aadhaar
for k in hit(cust, .004): cust[k][1] = ""                                                  # missing name
for k in hit(cust, .003): cust[k][8] = "G999"                                              # unknown geography
for k in hit(cust, .01): cust[k][1] = f" {cust[k][1]}  "                                   # spaces around names
for k in hit(cust, .03): cust[k][11] = "false"                                             # inactive customers
cust += [list(cust[k]) for k in hit(cust, .005)]                                           # duplicate rows
cust.append(["", "Walk In", "", "", "", "", "M", "1990-01-01", "G001", "Retail", "2026-11-01", "true", "2026-11-01 05:00:00"])  # missing id
write("customer_master.csv", ["customer_id", "customer_name", "email", "phone", "pan", "aadhaar", "gender", "date_of_birth", "geography_id",
                              "segment", "registration_date", "is_active", "load_ts"], cust)
cust_ids = [c[0] for c in cust[:2000]]

# ------------------------------------------------------------------ product master
CATALOG = {  # category: [(sub category, brands, price range)]
    "Electronics": [("Mobiles", ["Samsung", "Xiaomi", "OnePlus", "Realme", "Apple"], (8000, 90000)), ("Laptops", ["Dell", "HP", "Lenovo", "Asus", "Acer"], (30000, 150000)),
                    ("Audio", ["boAt", "JBL", "Sony", "Noise"], (800, 25000)), ("Televisions", ["LG", "Samsung", "Sony", "TCL"], (15000, 120000))],
    "Home & Kitchen": [("Cookware", ["Prestige", "Hawkins", "Pigeon"], (500, 6000)), ("Appliances", ["Bajaj", "Philips", "Havells", "Usha"], (1500, 30000)),
                       ("Furniture", ["Nilkamal", "Godrej", "Durian"], (2000, 60000))],
    "Fashion": [("Men Clothing", ["Raymond", "Allen Solly", "Van Heusen", "Peter England"], (500, 6000)), ("Women Clothing", ["Biba", "W", "Fabindia", "Global Desi"], (600, 8000)),
                ("Footwear", ["Bata", "Woodland", "Nike", "Adidas", "Puma"], (700, 12000))],
    "Grocery": [("Staples", ["Aashirvaad", "Fortune", "Tata"], (60, 1500)), ("Beverages", ["Tata Tea", "Nescafe", "Bru", "Red Label"], (90, 900)),
                ("Snacks", ["Haldiram's", "Lay's", "Britannia", "Parle"], (20, 400))],
    "Beauty": [("Skin Care", ["Himalaya", "Nivea", "Lakme", "Mamaearth"], (150, 2500)), ("Hair Care", ["Dove", "Parachute", "Sunsilk", "L'Oreal"], (120, 1500))],
}
prod, n = [], 0
for cat, subs in CATALOG.items():
    for sub, brands, (lo, hi) in subs:
        for _ in range(300 // 16 + 1):
            if n >= 300: break
            n += 1
            brand = rng.choice(brands); price = round(rng.uniform(lo, hi) / 10) * 10 - 1
            prod.append([f"P{n:04d}", f"{brand} {sub.rstrip('s')} {rng.choice(['Pro', 'Lite', 'Max', 'Plus', 'Classic', 'Neo', 'Prime'])} {rng.randint(1, 99)}",
                         cat, sub, brand, f"{price:.2f}", f"{price * rng.uniform(.55, .8):.2f}", rng.choice(["5", "12", "18", "18", "28"]),
                         (END - dt.timedelta(days=rng.randint(60, 1200))).isoformat(), "true", "2026-11-01 05:00:00"])
for k in hit(prod, .01): prod[k][5] = f"-{prod[k][5]}"                                     # negative price
for k in hit(prod, .01): prod[k][2] = prod[k][2].upper()                                   # inconsistent category case
for k in hit(prod, .007): prod[k][3] = ""                                                  # missing sub category
for k in hit(prod, .005): prod[k][7] = "15"                                                # GST rate that does not exist
prod += [list(prod[k]) for k in hit(prod, .01)]                                            # duplicate rows
write("product_master.csv", ["product_id", "product_name", "category", "sub_category", "brand", "unit_price", "cost_price", "gst_pct",
                             "launch_date", "is_active", "load_ts"], prod)
price_of = {p[0]: abs(float(p[5])) for p in prod}
prod_ids = list(price_of)

# ------------------------------------------------------------------ fact online sales
online, oid = [], 0
for day in DAYS:
    for _ in range(int(rng.uniform(560, 700))):
        oid += 1
        pid = rng.choice(prod_ids); qty = rng.choice([1, 1, 1, 2, 2, 3, 4]); disc = rng.choice([0, 0, 5, 10, 10, 15, 20])
        gross = round(price_of[pid] * qty, 2); net = round(gross * (1 - disc / 100), 2)
        od = day - dt.timedelta(days=rng.choice([0, 0, 0, 1]))
        online.append([f"ON{oid:08d}", od.isoformat(), rng.choice(cust_ids), pid, str(qty), f"{price_of[pid]:.2f}", str(disc), f"{gross:.2f}", f"{net:.2f}",
                       rng.choice(["UPI", "UPI", "Card", "Card", "NetBanking", "COD", "Wallet"]), rng.choice(["Website", "App", "App"]),
                       (od + dt.timedelta(days=rng.randint(1, 6))).isoformat(), rng.choice(["Delivered", "Delivered", "Delivered", "Shipped", "Cancelled", "Returned"]),
                       rng.choice(geo_ids), day.isoformat(), ts(day)])
for k in hit(online, .003): online[k][2] = ""                                              # missing customer
for k in hit(online, .002): online[k][3] = "P9999"                                         # unknown product
for k in hit(online, .002): online[k][4] = "-" + online[k][4]                             # negative quantity
for k in hit(online, .003): online[k][11] = (dt.date.fromisoformat(online[k][1]) - dt.timedelta(days=2)).isoformat()   # shipped before ordered
for k in hit(online, .002): online[k][6] = "45"                                            # discount above policy
for k in hit(online, .001): online[k][1] = (END + dt.timedelta(days=30)).isoformat()      # order date in the future
for k in hit(online, .001): online[k][0] = ""                                              # missing order id
online += [list(online[k]) for k in hit(online, .004)]                                     # ingest retries (exact duplicates)
write("fact_online_sales.csv", ["order_id", "order_date", "customer_id", "product_id", "quantity", "unit_price", "discount_pct", "gross_amount",
                                "net_amount", "payment_mode", "channel", "ship_date", "delivery_status", "ship_geography_id", "load_date", "load_ts"], online)

# ------------------------------------------------------------------ fact offline sales (stores)
STORES = [(f"S{i:02d}", rng.choice(geo_ids)) for i in range(1, 41)]
offline, iid = [], 0
for day in DAYS:
    for _ in range(int(rng.uniform(420, 540))):
        iid += 1
        store, g = rng.choice(STORES); pid = rng.choice(prod_ids); qty = rng.choice([1, 1, 2, 2, 3, 5]); disc = rng.choice([0, 0, 0, 5, 10])
        gross = round(price_of[pid] * qty, 2); net = round(gross * (1 - disc / 100), 2)
        offline.append([f"OF{iid:08d}", day.isoformat(), store, g, rng.choice(cust_ids) if rng.random() < .7 else "", pid, str(qty), f"{price_of[pid]:.2f}",
                        str(disc), f"{gross:.2f}", f"{net:.2f}", rng.choice(["Cash", "Cash", "Card", "UPI", "UPI"]), f"E{rng.randint(1, 160):03d}",
                        day.isoformat(), ts(day, 21, 23)])
for k in hit(offline, .002): offline[k][5] = "P9999"                                       # unknown product
for k in hit(offline, .002): offline[k][6] = "0"                                           # zero quantity
for k in hit(offline, .003): offline[k][10] = f"{float(offline[k][10]) * 1.5:.2f}"        # net above gross
for k in hit(offline, .002): offline[k][11] = "Cheque??"                                   # unknown payment mode
for k in hit(offline, .001): offline[k][0] = ""                                            # missing invoice id
offline += [list(offline[k]) for k in hit(offline, .004)]                                  # duplicates
write("fact_offline_sales.csv", ["invoice_id", "invoice_date", "store_code", "geography_id", "customer_id", "product_id", "quantity", "unit_price",
                                 "discount_pct", "gross_amount", "net_amount", "payment_mode", "salesperson_id", "load_date", "load_ts"], offline)
