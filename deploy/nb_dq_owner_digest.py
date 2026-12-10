force = "0"                      # parameter: "1" = send even if a digest was already sent today
dry_run = "0"                    # parameter: "1" = work out who would get what and write it to the audit log, send nothing
# %%
%run nb_dq_lib
# %%
# nb_dq_owner_digest - ONE e-mail per data owner / data engineer listing only what needs attention on THEIR datasets:
# failing rules, an unusual score drop, a Critical rule that started failing, or no check for days. People with nothing to
# act on get nothing. Sent through the same mail flow as the failure alerts (dbo.app_setting alert_flow_url). Run daily
# (schedule it on the Audit log page) or from the app: "Send digest now".
import json, html as _h, datetime as dt, requests

FORCE, DRY = str(force).strip() == "1", str(dry_run).strip() == "1"
conn = cfg_sql()
def rows(q, *a):
    cur = conn.cursor(); cur.execute(q, *a); cols = [c[0] for c in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]
def setting(k):
    r = rows("SELECT setting_value FROM dbo.app_setting WHERE setting_key = ?", k); return (r[0]["setting_value"] or "") if r else ""
def put_setting(k, v):
    cur = conn.cursor(); cur.execute("UPDATE dbo.app_setting SET setting_value = ? WHERE setting_key = ?", v, k)
    if cur.rowcount == 0: cur.execute("INSERT INTO dbo.app_setting (setting_key, setting_value) VALUES (?, ?)", k, v)
    conn.commit()

now = dt.datetime.now(); today = now.date().isoformat()
url = setting("alert_flow_url")
if not DRY and not url:
    _audit(conn, "Alerts", "Owner digest skipped", "digest", "no mail flow is set up (alert_flow_url)", "Skipped"); conn.commit()
    notebookutils.notebook.exit(json.dumps({"sent": 0, "note": "e-mail alerts are off"}))
if not DRY and not FORCE and setting("digest_last_sent") == today:
    notebookutils.notebook.exit(json.dumps({"sent": 0, "note": "already sent today"}))

active = {r.dataset_id: r.asDict() for r in spark.table("dq_dataset").where("is_active").collect()}
runs = {}
for r in spark.table("dq_run").where(F.col("dataset_id").isin(list(active))).orderBy("end_ts").collect():
    runs.setdefault(r.dataset_id, []).append(r.asDict())
latest = {d: v[-1] for d, v in runs.items()}
failing = {}
if latest:
    ids = [v["run_id"] for v in latest.values()]
    for r in spark.table("dq_result").where(F.col("run_id").isin(ids) & F.col("status").isin("Fail", "Error")).collect():
        failing.setdefault(r.dataset_id, []).append(r.asDict())
quar = {r.dataset_id: r["n"] for r in spark.table("dq_quarantine").where(F.col("run_id").isin([v["run_id"] for v in latest.values()]) & (F.col("remediation_status") == "New"))
        .groupBy("dataset_id").agg(F.count(F.lit(1)).alias("n")).collect()} if latest else {}
settings = {r["dataset_id"]: r for r in rows("SELECT * FROM dbo.dataset_setting")}

def notes_for(did):
    """Unusual changes: same rules as the app's 'Unusual changes' card."""
    series = runs.get(did, []); out = []
    if not series: return out
    last = series[-1]
    end = last["end_ts"]; age = (now - end).total_seconds() / 86400 if end else 0
    if age > 2: out.append(("stale", f"No check for {int(age)} days"))
    before = [x["dq_score"] for x in series[:-1]][-14:]
    if len(before) >= 3:
        mean = sum(before) / len(before); sd = (sum((x - mean) ** 2 for x in before) / len(before)) ** 0.5; band = max(1.0, 2 * sd)
        delta = last["dq_score"] - mean
        if last["dq_score"] < mean - band and delta <= -2: out.append(("drop", f"Score dropped {abs(round(delta, 1))} points (now {last['dq_score']:.2f}, normally {mean:.2f})"))
    if len(series) >= 2 and last["status"] == "Failed" and series[-2]["status"] != "Failed": out.append(("critical", "A Critical rule started failing"))
    return out

per = {}                                                       # recipient -> [dataset item]
for did, ds in active.items():
    last = latest.get(did)
    if not last: continue
    f, notes = failing.get(did, []), notes_for(did)
    if not f and not notes: continue
    s = settings.get(did, {})
    rcpt = list(dict.fromkeys(e.strip().lower() for e in (s.get("data_owner") or ds.get("owner_email") or "", s.get("data_engineer_1") or "", s.get("data_engineer_2") or "") if e and "@" in e))
    item = {"dataset_id": did, "score": last["dq_score"], "status": last["status"], "failing": f, "quarantined": quar.get(did, 0), "notes": [n[1] for n in notes],
            "critical": any(x["severity"] == "Critical" for x in f)}
    for e in rcpt: per.setdefault(e, []).append(item)

def mail_html(items):
    blocks = ""
    for it in sorted(items, key=lambda x: (not x["critical"], x["score"])):
        rules = "".join(f"<tr><td style='padding:2px 12px 2px 0'>{_h.escape(x['rule_id'])}</td><td style='padding:2px 12px 2px 0'>{_h.escape(x['severity'])}</td><td>{x['pass_pct']}% pass</td></tr>" for x in it["failing"][:6])
        more = f"<tr><td colspan='3' style='color:#8a8a8a'>and {len(it['failing']) - 6} more</td></tr>" if len(it["failing"]) > 6 else ""
        notes = "".join(f"<li>{_h.escape(n)}</li>" for n in it["notes"])
        blocks += (f"<div style='border:1px solid #e0e0e0;border-left:4px solid {'#c50f1f' if it['critical'] else '#d98a00'};border-radius:6px;padding:10px 14px;margin:0 0 12px'>"
                   f"<b style='font-size:15px'>{_h.escape(it['dataset_id'])}</b> &nbsp; score <b>{it['score']:.2f}</b> · {_h.escape(it['status'])}"
                   + (f" · {it['quarantined']} record(s) in Quarantine" if it["quarantined"] else "")
                   + (f"<ul style='margin:6px 0 0 18px;padding:0'>{notes}</ul>" if notes else "")
                   + (f"<table style='border-collapse:collapse;font-size:13px;margin-top:6px'>{rules}{more}</table>" if rules else "") + "</div>")
    return (f"<div style='font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#242424'><h2 style='font-size:18px'>Data quality: {len(items)} dataset(s) need your attention</h2>"
            f"{blocks}<p><a href='{APP_URL}'>Open the DQ Console</a> (Results and Quarantine tabs)</p>"
            f"<p style='color:#8a8a8a;font-size:12px'>You get this daily digest because you are a data owner or data engineer of these datasets. Nothing is sent on days when everything is fine.</p></div>")

sent = failed = 0
for email, items in sorted(per.items()):
    subject = f"[DQ] Daily digest: {len(items)} dataset(s) need attention" + (" (Critical)" if any(i["critical"] for i in items) else "")
    detail = f"to {email} · " + ", ".join(i["dataset_id"] for i in items)
    if DRY:
        print(subject, "->", detail); continue
    try:
        r = requests.post(url, json={"to": email, "subject": subject, "html": mail_html(items), "datasetId": items[0]["dataset_id"], "event": "Daily digest"}, timeout=30)
        ok = r.status_code < 300
        _audit(conn, "Alerts", f"Owner digest {'sent' if ok else 'failed'}", email, detail[:1800] + ("" if ok else f" · HTTP {r.status_code}"), "Completed" if ok else "Failed")
        sent += ok; failed += (not ok)
    except Exception as ex:
        _audit(conn, "Alerts", "Owner digest failed", email, f"{detail[:1500]} · {str(ex)[:200]}", "Failed"); failed += 1
    conn.commit()
if DRY:
    _audit(conn, "Alerts", "Owner digest preview", "digest", f"{len(per)} recipient(s) would get a digest: " + "; ".join(f"{e} ({len(i)} dataset(s))" for e, i in sorted(per.items()))[:1800] if per else "nobody has anything to act on today", "Completed"); conn.commit()
elif not failed: put_setting("digest_last_sent", today)
conn.close()
print({"recipients": len(per), "sent": sent, "failed": failed})
notebookutils.notebook.exit(json.dumps({"dry_run": DRY, "recipients": len(per), "sent": sent, "failed": failed}))
