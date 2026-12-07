import { useEffect, useState } from 'react';
import { listAudit, loadConfigLog, type AuditEntry, type ConfigLogRow } from './api';
import { auditCsv, filterAudit, mergeAudit, SYNC_USER } from './auditLog';
import { Badge, ErrorCard, Loading } from './ui';

const DAYS = [1, 7, 30, 90, 365];
const AREAS = ['Datasets', 'Rules', 'Run', 'Schedule', 'Quarantine'];
const when = (ms: number) => new Date(ms).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const outcomeCls = (o: string) => (o === 'Applied' || o === 'Completed' ? 'pass' : o === 'Refused' || o === 'Failed' ? 'fail' : 'neutral');

/**
 * Audit log: who did what and when. User actions come from dbo.audit_log (the server stamps the signed-in user);
 * "System (config sync)" rows show what the background sync did with each saved edit.
 */
export function AuditView() {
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
      <div className="hint" style={{ marginTop: 8 }}>Times are in your local time zone. The user on each entry is the signed-in account as verified by the server. The audit log is kept when a dataset is deleted.</div>
    </>
  );
}
