# nb_dq_audit_cleanup - deletes audit log entries older than the retention period set in the app
# (Audit log -> Settings: 30 to 365 days, default 90; dbo.app_setting audit_retention_days).
# Started from the app ("Run cleanup now") or by its daily Fabric schedule (set from the app). Re-runnable.
import json, struct, pyodbc

SERVER = "__SQL_SERVER__"
DB = "__SQL_DB__"
MIN_DAYS, MAX_DAYS, DEFAULT_DAYS = 30, 365, 90

tok = notebookutils.credentials.getToken("https://database.windows.net/").encode("utf-16-le")
conn = pyodbc.connect(f"Driver={{ODBC Driver 18 for SQL Server}};Server=tcp:{SERVER},1433;Database={DB};Encrypt=yes;TrustServerCertificate=no",
                      attrs_before={1256: struct.pack(f"<I{len(tok)}s", len(tok), tok)})
cur = conn.cursor()
cur.execute("SELECT setting_value FROM dbo.app_setting WHERE setting_key = 'audit_retention_days'")
row = cur.fetchone()
try:
    days = int(row[0]) if row and row[0] else DEFAULT_DAYS
except ValueError:
    days = DEFAULT_DAYS
days = max(MIN_DAYS, min(MAX_DAYS, days))          # never below 30 days, whatever is stored

cur.execute("DELETE FROM dbo.audit_log WHERE at_utc < DATEADD(day, -?, SYSUTCDATETIME())", days)
deleted = cur.rowcount if cur.rowcount is not None and cur.rowcount >= 0 else 0
cur.execute("INSERT INTO dbo.audit_log (user_email, area, action, target, details, outcome) VALUES (?, ?, ?, ?, ?, ?)",
            "System (audit cleanup)", "Settings", "Audit log cleaned", "dbo.audit_log",
            f"{deleted} entr{'y' if deleted == 1 else 'ies'} older than {days} days deleted", "Completed")
conn.commit(); conn.close()

summary = {"deleted": deleted, "retention_days": days}
print(summary)
notebookutils.notebook.exit(json.dumps(summary))
