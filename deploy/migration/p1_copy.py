import json
SALES = "303a5057-f9d2-4294-bcf0-68195f2204a9"
LH = {"lh_sales": "d596839f-ff04-4463-a46c-6aff822ebf89", "lh_crm": "9b35d61b-3089-43fd-867d-1dbe46321aba"}
def p(lh, schema, table): return f"abfss://{SALES}@onelake.dfs.fabric.microsoft.com/{LH[lh]}/Tables/{schema}/{table}"
# source table in lh_dq -> (lakehouse, schema, table) in DQ-Sales
MAP = {
  "bronze_sales_orders": ("lh_sales", "bronze", "orders"),
  "silver_sales_orders": ("lh_sales", "silver", "orders"),
  "fact_sales":          ("lh_sales", "gold",   "sales"),
  "dim_customer":        ("lh_crm",   "gold",   "customers"),
  "ref_country":         ("lh_crm",   "ref",    "countries"),
}
res = {}
try: notebookutils.fs.rm(p("lh_sales", "bronze", "probe"), True)
except Exception as e: res["probe_cleanup"] = str(e)[:200]
for src, (lh, sch, tbl) in MAP.items():
    df = spark.table(src)
    df.write.mode("overwrite").format("delta").save(p(lh, sch, tbl))
    n_src = df.count(); n_dst = spark.read.format("delta").load(p(lh, sch, tbl)).count()
    cols_ok = spark.read.format("delta").load(p(lh, sch, tbl)).schema == df.schema
    res[f"{lh}.{sch}.{tbl}"] = {"from": src, "source": n_src, "copy": n_dst, "schema_equal": cols_ok}
notebookutils.fs.put("Files/migration/p1_copy.json", json.dumps(res, indent=1), True)
notebookutils.notebook.exit("copied")
