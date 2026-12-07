import { useEffect, useState } from 'react';
import {
  AUDIT_CLEANUP, getAppSettings, getSchedules, listAudit, loadConfigLog, runWithRetry, saveDailySchedule, sendTestAlert, setAlertFlow,
  setAuditRetention, type AppSettings, type AuditEntry, type ConfigLogRow,
} from './api';
import { auditCsv, filterAudit, mergeAudit, SYNC_USER } from './auditLog';
import { useDq } from './store';
import { Badge, ErrorCard, Loading } from './ui';

const DAYS = [1, 7, 30, 90, 365];
const AREAS = ['Datasets', 'Rules', 'Run', 'Schedule', 'Quarantine', 'Settings', 'Alerts'];
const when = (ms: number) => new Date(ms).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const outcomeCls = (o: string) => (o === 'Applied' || o === 'Completed' ? 'pass' : o === 'Refused' || o === 'Failed' ? 'fail' : 'neutral');

/**
 * Audit log: who did what and when. User actions come from dbo.audit_log (the server stamps the signed-in user);
 * "System (config sync)" rows show what the background sync did with each saved edit.
 */
export function AuditView() {
  const d = useDq();
  const [days, setDays] = useState(7);
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<{ key: string; audit: AuditEntry[]; sync: ConfigLogRow[]; err: string; at: number } | null>(null);
  const [area, setArea] = useState('ALL');
  const [user, setUser] = useState('ALL');
  const [text, setText] = useState('');
  const [system, setSystem] = useState(true);
  const key = `${days}|${attempt}`;

  useEffect(() => {
    let live = true;
    Promise.all([listAudit(days), loadConfigLog(1000).catch(() => [] as ConfigLogRow[])])
      .then(([audit, sync]) => { if (live) setData({ key, audit, sync, err: '', at: Date.now() }); })
      .catch((e) => { if (live) setData({ key, audit: [], sync: [], err: String((e as Error).message ?? e), at: Date.now() }); });
    return () => { live = false; };
  }, [days, key]);

  const current = data?.key === key ? data : null;
  if (!current) return <Loading what="the audit log" />;
  if (current.err) return <ErrorCard error={`Could not read the audit log: ${current.err}`} onRetry={() => setAttempt((a) => a + 1)} />;

  const all = mergeAudit(current.audit, current.sync, current.at - days * 86400000);
  const users = [...new Set(all.map((x) => x.user))].sort((a, b) => (a === SYNC_USER ? 1 : b === SYNC_USER ? -1 : a.localeCompare(b)));
  const list = filterAudit(all, { area, user, text, system });
  const shown = list.slice(0, 1000);

  const download = () => {
    const url = URL.createObjectURL(new Blob([auditCsv(list)], { type: 'text/csv' }));
    const a = document.createElement('a'); a.href = url; a.download = `dq-audit-log-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  return (
    <>
      <div className="toolbar">
        <span className="muted">Period</span>
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
          {DAYS.map((d) => <option key={d} value={d}>{d === 1 ? 'Last 24 hours' : `Last ${d} days`}</option>)}</select>
        <span className="muted">Area</span>
        <select value={area} onChange={(e) => setArea(e.target.value)} aria-label="Area">
          <option value="ALL">All areas</option>{AREAS.map((k) => <option key={k}>{k}</option>)}</select>
        <span className="muted">User</span>
        <select value={user} onChange={(e) => setUser(e.target.value)} aria-label="User" style={{ minWidth: 200 }}>
          <option value="ALL">All users</option>{users.map((k) => <option key={k}>{k}</option>)}</select>
        <input type="search" placeholder="Search action, item or details" value={text} onChange={(e) => setText(e.target.value)} aria-label="Search" style={{ minWidth: 220 }} />
        <label className="muted" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={system} onChange={(e) => setSystem(e.target.checked)} /> Show sync results</label>
        <span style={{ flex: 1 }} />
        <span className="muted">{list.length.toLocaleString()} entr{list.length === 1 ? 'y' : 'ies'}{list.length > shown.length ? ` · first ${shown.length.toLocaleString()} shown` : ''}</span>
        <button className="btn sm" onClick={() => setAttempt((a) => a + 1)}>Refresh</button>
        <button className="btn sm" onClick={download} disabled={!list.length}>Download CSV</button>
        <button className="btn sm" onClick={() => d.openDrawer(<AuditSettings onChanged={() => setAttempt((a) => a + 1)} />)}>Settings</button>
      </div>
      <div className="card" style={{ padding: 0 }}>
        <table><thead><tr><th style={{ width: 170 }}>When</th><th>User</th><th>Area</th><th>Action</th><th>Item</th><th>Details</th><th>Outcome</th></tr></thead>
          <tbody>
            {shown.map((x) => (
              <tr key={x.key}>
                <td className="muted" style={{ whiteSpace: 'nowrap' }}>{when(x.at)}</td>
                <td style={x.system ? { color: 'var(--ink3)' } : undefined}>{x.user}</td>
                <td>{x.area}</td><td><b>{x.action}</b></td>
                <td className="mono" style={{ maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={x.target}>{x.target || '—'}</td>
                <td className="muted" style={{ fontSize: 12, maxWidth: 360 }}>{x.details || '—'}</td>
                <td>{x.outcome ? <Badge cls={outcomeCls(x.outcome)}>{x.outcome}</Badge> : '—'}</td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={7} className="empty">No audit entries for this filter.</td></tr>}
          </tbody></table>
      </div>
      <div className="hint" style={{ marginTop: 8 }}>Times are in your local time zone. The user on each entry is the signed-in account as verified by the server. Entries are kept for the retention period set under Settings, also when a dataset is deleted.</div>
    </>
  );
}

type Sched = Awaited<ReturnType<typeof getSchedules>>[number];
const RETENTION_PICKS = [30, 90, 180, 365];

/** Audit retention (30-365 days), the cleanup notebook (run now / daily schedule) and the alert mail flow. */
function AuditSettings({ onChanged }: { onChanged: () => void }) {
  const d = useDq();
  const [s, setS] = useState<AppSettings | null>(null);
  const [err, setErr] = useState('');
  const [days, setDays] = useState(90);
  const [sched, setSched] = useState<Sched | null | undefined>(undefined);   // undefined = loading, null = none yet
  const [time, setTime] = useState('02:00');
  const [schedOn, setSchedOn] = useState(true);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    let live = true;
    getAppSettings().then((x) => { if (live) { setS(x); setDays(x.auditRetentionDays); } }).catch((e) => { if (live) setErr((e as Error).message); });
    getSchedules(AUDIT_CLEANUP).then((l) => {
      if (!live) return;
      setSched(l[0] ?? null);
      if (l[0]) { setSchedOn(l[0].enabled); if (l[0].times[0]) setTime(l[0].times[0]); }
    }).catch(() => { if (live) setSched(null); });
    return () => { live = false; };
  }, []);

  const act = async (label: string, f: () => Promise<string | void>) => {
    setBusy(label); setNote('');
    try { const m = await f(); if (m) setNote(m); onChanged(); }
    catch (e) { setNote(`Could not ${label.toLowerCase()}: ${(e as Error).message}`); }
    setBusy('');
  };
  const validDays = Number.isInteger(days) && days >= 30 && days <= 365;

  return (
    <>
      <header><h2>Audit log and alert settings</h2><button className="x" onClick={d.closeDrawer}>×</button></header>
      <div className="body">
        {err && <ErrorCard error={`Could not read the settings: ${err}`} />}
        {!s && !err && <Loading what="settings" />}
        {s && <>
          <h3 className="set-h">Retention</h3>
          <div className="field"><label>Keep audit entries for (days, 30 to 365)</label>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <input type="number" min={30} max={365} value={days} onChange={(e) => setDays(Math.floor(Number(e.target.value)))} style={{ width: 110 }} disabled={!!busy} />
              {RETENTION_PICKS.map((p) => <button key={p} className={`chip ${days === p ? 'on' : ''}`} onClick={() => setDays(p)} disabled={!!busy}>{p} days</button>)}
            </div>
            {!validDays && <div className="hint" style={{ color: 'var(--bad)' }}>Choose a number between 30 and 365.</div>}
            <div className="hint">Saved: {s.auditRetentionDays} days. The cleanup deletes entries older than this.</div></div>
          <button className="btn pri" disabled={!validDays || days === s.auditRetentionDays || !!busy}
            onClick={() => void act('Save retention', async () => { const r = await setAuditRetention(days); setS({ ...s, auditRetentionDays: r.auditRetentionDays }); return `Retention set to ${r.auditRetentionDays} days.`; })}>
            {busy === 'Save retention' ? 'Saving…' : 'Save retention'}</button>

          <h3 className="set-h">Cleanup</h3>
          <p className="muted" style={{ margin: '0 0 10px', fontSize: 13 }}>The notebook <span className="mono">nb_dq_audit_cleanup</span> deletes entries older than the retention period. Run it now, or daily at a set time.</p>
          <button className="btn" disabled={!!busy}
            onClick={() => void act('Run cleanup', async () => {
              const j = await runWithRetry(AUDIT_CLEANUP, {}, (st) => setNote(`Cleanup: ${st}`));
              return j.status === 'Completed' ? 'Cleanup finished. See the "Audit log cleaned" entry for how many entries were deleted.' : `Cleanup ${j.status}${j.failureMessage ? `: ${j.failureMessage}` : ''}`;
            })}>{busy === 'Run cleanup' ? 'Running… (about a minute)' : 'Run cleanup now'}</button>
          <div className="field" style={{ marginTop: 14 }}><label>Daily cleanup (India Standard Time)</label>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <input type="time" value={time} onChange={(e) => setTime(e.target.value)} style={{ width: 130 }} disabled={!!busy} />
              <button className={`switch ${schedOn ? 'on' : ''}`} role="switch" aria-checked={schedOn} aria-label="Daily cleanup on" onClick={() => setSchedOn(!schedOn)} disabled={!!busy} />
              <span>{schedOn ? 'On' : 'Off'}</span>
            </div>
            <div className="hint">{sched === undefined ? 'Reading the schedule…' : sched ? `Current: daily at ${sched.times.join(', ') || '—'}, ${sched.enabled ? 'on' : 'off'}.` : 'No schedule yet.'}</div></div>
          <button className="btn pri" disabled={!!busy || !/^\d\d:\d\d$/.test(time)}
            onClick={() => void act('Save schedule', async () => { const r = await saveDailySchedule(AUDIT_CLEANUP, time, schedOn); setSched(r); return `Cleanup scheduled daily at ${time}, ${schedOn ? 'on' : 'off'}.`; })}>
            {busy === 'Save schedule' ? 'Saving…' : 'Save schedule'}</button>

          <h3 className="set-h">Alert e-mails</h3>
          <p className="muted" style={{ margin: '0 0 10px', fontSize: 13 }}>
            Data owners and data engineers get e-mails through a mail flow: {s.alertFlowSet ? <b>set ({s.alertFlowHost})</b> : <b style={{ color: 'var(--bad)' }}>not set, so no e-mails are sent yet</b>}.</p>
          <div className="field"><label>Mail flow URL (Power Automate "When an HTTP request is received")</label>
            <input type="password" autoComplete="off" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={s.alertFlowSet ? 'Paste a new URL to replace the saved one' : 'https://…'} disabled={!!busy} /></div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn pri" disabled={!url.trim() || !!busy}
              onClick={() => void act('Save mail flow', async () => { const r = await setAlertFlow(url.trim()); setS({ ...s, ...r }); setUrl(''); return 'Mail flow saved.'; })}>Save mail flow</button>
            <button className="btn" disabled={!s.alertFlowSet || !!busy}
              onClick={() => void act('Send test', async () => { const r = await sendTestAlert(); return r.result === 'sent' ? 'Test e-mail sent to you. Check your inbox.' : `Test e-mail ${r.result}.`; })}>Send test e-mail to me</button>
            {s.alertFlowSet && <button className="btn" disabled={!!busy}
              onClick={() => void act('Remove mail flow', async () => { const r = await setAlertFlow(''); setS({ ...s, ...r }); return 'Mail flow removed: alerts are no longer e-mailed.'; })}>Remove</button>}
          </div>
          <details style={{ marginTop: 12, fontSize: 13 }}><summary style={{ cursor: 'pointer' }}>How to create the mail flow (5 minutes)</summary>
            <ol style={{ paddingLeft: 18, lineHeight: 1.6 }}>
              <li>In Power Automate, create an <b>Instant cloud flow</b> with the trigger <b>When an HTTP request is received</b>. Set who can trigger it to <b>Anyone</b>.</li>
              <li>Request body JSON schema: <code className="mono">{'{"type":"object","properties":{"to":{"type":"string"},"subject":{"type":"string"},"html":{"type":"string"}}}'}</code></li>
              <li>Add <b>Office 365 Outlook → Send an email (V2)</b>: To = <code>to</code>, Subject = <code>subject</code>, Body = <code>html</code>. Use a shared mailbox account if possible.</li>
              <li>Save, copy the trigger's HTTP URL, paste it above, then press <b>Send test e-mail to me</b>.</li>
            </ol></details>
        </>}
        {note && <div className="banner" role="status" style={{ marginTop: 14 }}>{note}</div>}
      </div>
      <footer><button className="btn" onClick={d.closeDrawer} disabled={!!busy}>Close</button></footer>
    </>
  );
}
