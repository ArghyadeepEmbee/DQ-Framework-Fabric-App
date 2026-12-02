import json
SALES = "303a5057-f9d2-4294-bcf0-68195f2204a9"; LH = "d596839f-ff04-4463-a46c-6aff822ebf89"
base = f"abfss://{SALES}@onelake.dfs.fabric.microsoft.com/{LH}/Tables"
out = {}
try:
    df = spark.createDataFrame([(1,"a"),(2,"b")], "id int, v string")
    df.write.mode("overwrite").format("delta").save(f"{base}/bronze/probe")
    out["write"] = "ok"
    out["read_back"] = spark.read.format("delta").load(f"{base}/bronze/probe").count()
except Exception as e:
    out["error"] = str(e)[:600]
notebookutils.fs.put("Files/migration/xws_probe.json", json.dumps(out), True)
notebookutils.notebook.exit("done")
