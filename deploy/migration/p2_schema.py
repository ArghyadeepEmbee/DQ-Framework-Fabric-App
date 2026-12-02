import struct, pyodbc, json
out = {}
# 1) Delta: dq_dataset gets workspace_id + lakehouse_id (empty = the home workspace / lakehouse by name)
cols = spark.table("dq_dataset").columns
for c in ("workspace_id", "lakehouse_id"):
    if c not in cols:
        spark.sql(f"ALTER TABLE dq_dataset ADD COLUMNS ({c} string)")
out["dq_dataset_columns"] = spark.table("dq_dataset").columns
# 2) config database: dataset_edit gets the same two columns
SERVER = "ckmyu4mnjwou3l42vpr5zjbmwi-pxwem3jdh6uudlfcpdx6rmjmze.database.fabric.microsoft.com"
DB = "sqldb_dq_config-bac33bd4-4efc-4f56-9a72-af81e15fe4c8"
tok = notebookutils.credentials.getToken("https://database.windows.net/").encode("utf-16-le")
cn = pyodbc.connect(f"DRIVER={{ODBC Driver 18 for SQL Server}};SERVER={SERVER};DATABASE={DB};Encrypt=yes", attrs_before={1256: struct.pack(f"<I{len(tok)}s", len(tok), tok)})
cur = cn.cursor()
for c in ("workspace_id", "lakehouse_id"):
    cur.execute(f"IF COL_LENGTH('dbo.dataset_edit','{c}') IS NULL ALTER TABLE dbo.dataset_edit ADD {c} NVARCHAR(100) NULL")
cn.commit()
cur.execute("select name from sys.columns where object_id = OBJECT_ID('dbo.dataset_edit') order by column_id")
out["dataset_edit_columns"] = [r[0] for r in cur.fetchall()]
notebookutils.fs.put("Files/migration/p2_schema.json", json.dumps(out, indent=1), True)
notebookutils.notebook.exit("schema ok")
