import { useEffect, useState } from 'react';
import {
  HOME_WORKSPACE_ID, assignRecord, currentUser, listAccessMembers, listAssignments, loadQuarantine, logAudit, runAndWait, saveRemediation,
  type AccessMember, type Assignment, type QuarantineRow,
} from './api';
import { useDq } from './store';
import { Badge, ErrorCard, Loading } from './ui';
import { applyEditsNow, autoSync } from './Rules';
import { makeMatcher } from './quarantineFilter';

export function QuarantineView() {
  const d = useDq();
  const [loaded, setLoaded] = useState<{ key: string; rows: QuarantineRow[]; err: string } | null>(null);
  const [ds, setDs] = useState('ALL');
  const [ws, setWs] = useState('ALL');
  const [lh, setLh] = useState('ALL');
  const [severity, setSeverity] = useState('ALL');
  const [rule, setRule] = useState('ALL');
  const [pending, setPending] = useState<Record<string, string>>({}); // key -> status saved, waiting for sync
  const [msg, setMsg] = useState('');
  const [assigned, setAssigned] = useState<'ALL' | 'ME' | 'NONE' | string>('ALL');
  // assignments live in the config database (no Spark job): read once, then updated in place on every change
  const [assignments, setAssignments] = useState<Record<string, Assignment> | null>(null);
  const [assignErr, setAssignErr] = useState('');
  const [members, setMembers] = useState<Record<string, { list: AccessMember[]; groups: number } | { err: string }>>({});
  const [me, setMe] = useState('');
  const [busyKey, setBusyKey] = useState('');

  useEffect(() => {
    let live = true;
    currentUser().then((e) => { if (live) setMe(e); });
    listAssignments()
      .then((l) => { if (live) setAssignments(Object.fromEntries(l.map((a) => [`${a.datasetId}|${a.ruleId}|${a.recordKey}`, a]))); })
      .catch((e) => { if (live) { setAssignments({}); setAssignErr((e as Error).message); } });
    return () => { live = false; };
  }, []);

  // who can be assigned: users with a role in each workspace that holds a dataset (asked once per workspace)
  const wsIds = [...new Set(d.datasets.map((x) => x.workspace_id || HOME_WORKSPACE_ID))].sort().join(',');
  useEffect(() => {
    let live = true;
    for (const id of wsIds.split(',').filter(Boolean)) {
      listAccessMembers(id)
        .then((r) => { if (live) setMembers((m) => ({ ...m, [id]: { list: r.members, groups: r.groupsNotListed } })); })
        .catch((e) => { if (live) setMembers((m) => ({ ...m, [id]: { err: (e as Error).message } })); });
    }
    return () => { live = false; };
  }, [wsIds]);

  const latestIds = (() => {
    const seen = new Set<string>(); const ids: string[] = [];
    for (const s of d.scores) if (!seen.has(s.dataset_id)) { seen.add(s.dataset_id); ids.push(s.run_id); }
    return ids;
  })();
  const key = latestIds.join(',');
  // results are keyed by the run ids they were loaded for, so state is only set from promise callbacks
  const current = loaded?.key === key ? loaded : null;
  const rows: QuarantineRow[] | null = latestIds.length ? (current ? current.rows : null) : [];
  const err = current?.err ?? '';
  useEffect(() => {
    if (!key) return;
    const ids = key.split(',');
    let live = true;
    loadQuarantine(ids)
      .then((r) => { if (live) setLoaded({ key, rows: r, err: '' }); })
      .catch((e) => { if (live) setLoaded({ key, rows: [], err: String(e.message ?? e) }); });
    return () => { live = false; };
  }, [key]);

  useEffect(() => {
    const h = (ev: Event) => {
      if ((ev as CustomEvent).detail.name !== 'reprocess') return;
      setMsg('Starting pl_dq_master to re-check fixed records…');
      runAndWait('pl_dq_master', {}, (s) => setMsg(`pl_dq_master: ${s}`), 15000)
        .then((j) => { setMsg(`pl_dq_master ${j.status}${j.failureMessage ? ` — ${j.failureMessage}` : ''}`); void d.reload(); })
        .catch((e) => setMsg(`Could not start: ${e.message}`));
    };
    window.addEventListener('dq-act', h);
    return () => window.removeEventListener('dq-act', h);
  }, [d]);

  if (d.error) return <ErrorCard error={d.error} onRetry={() => void d.reload()} />;
  if (rows === null && !err) return <Loading what="quarantined records" />;
  if (err) return <ErrorCard error={err} />;

  const rk = (q: QuarantineRow) => `${q.dataset_id}|${q.rule_id}|${q.record_key}`;
  const statusOf = (q: QuarantineRow) => pending[rk(q)] ?? q.remediation_status;
  const all = rows ?? [];
  const sevOfRule = (ruleId: string) => d.rules.find((r) => r.rule_id === ruleId)?.severity ?? '';
  const sev = (q: QuarantineRow) => sevOfRule(q.rule_id);
  // cascading scope: workspace -> lakehouse -> dataset. One matcher drives the list, the count and the "shown" figure.
  const { inScope, matches, wsOf } = makeMatcher(d.datasets, { ws, lh, ds, severity }, HOME_WORKSPACE_ID, sevOfRule);
  const wsOptions = [...new Set(d.datasets.map(wsOf))];
  const lhOptions = [...new Set(d.datasets.filter((x) => ws === 'ALL' || wsOf(x) === ws).map((x) => x.lakehouse))].sort();
  const ak = (q: QuarantineRow) => `${q.dataset_id}|${q.rule_id}|${q.record_key}`;
  const assigneeOf = (q: QuarantineRow) => assignments?.[ak(q)]?.assignedTo ?? '';
  const wsOfDs = (id: string) => { const x = d.datasets.find((y) => y.dataset_id === id); return x ? wsOf(x) : HOME_WORKSPACE_ID; };
  const byAssignee = (q: QuarantineRow) => assigned === 'ALL' || (assigned === 'ME' ? !!me && assigneeOf(q) === me : assigned === 'NONE' ? !assigneeOf(q) : assigneeOf(q) === assigned);
  const scoped = all.filter((q) => matches(q.dataset_id, q.rule_id) && (rule === 'ALL' || q.rule_id === rule));
  const list = scoped.filter(byAssignee);
  const mine = me ? scoped.filter((q) => assigneeOf(q) === me).length : 0;
  const assigneesInScope = [...new Map(scoped.map((q) => assignments?.[ak(q)]).filter((a): a is Assignment => !!a && a.assignedTo !== me)
    .map((a) => [a.assignedTo, a.assignedToName || a.assignedTo])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const rulesWithQ = [...new Set(all.filter((q) => matches(q.dataset_id, q.rule_id)).map((q) => q.rule_id))].sort();
  const total = d.qcounts.filter((x) => matches(x.dataset_id, x.rule_id)).reduce((a, b) => a + b.n, 0);
  const fixed = list.filter((q) => statusOf(q) === 'Fixed').length;

  const setStatus = async (q: QuarantineRow, status: string) => {
    try {
      await saveRemediation(q.dataset_id, q.rule_id, q.record_key, status, me || undefined);
      setPending((p) => ({ ...p, [rk(q)]: status }));
      d.toast(`${q.record_key} → ${status} · applying…`);
      void logAudit('Quarantine', `Status set to ${status}`, `${q.dataset_id} / ${q.rule_id} / ${q.record_key}`, `was ${statusOf(q)}`);
      autoSync(d.toast, d.reload);
    } catch (e) { d.toast(`Could not save: ${(e as Error).message}`); }
  };
  const assign = async (q: QuarantineRow, email: string) => {
    setBusyKey(ak(q));
    try {
      const a = await assignRecord(wsOfDs(q.dataset_id), q.dataset_id, q.rule_id, q.record_key, email);
      setAssignments((m) => { const n = { ...(m ?? {}) }; if (a.assignedTo) n[ak(q)] = a; else delete n[ak(q)]; return n; });
      const what = q.record_key || `Record with an empty key (${q.rule_id})`;
      d.toast(a.assignedTo ? `${what} assigned to ${a.assignedToName || a.assignedTo}` : `${what} unassigned`);
    } catch (e) { d.toast(`Could not assign: ${(e as Error).message}`, 8000); }
    setBusyKey('');
  };
  const assignCell = (q: QuarantineRow) => {
    const ws = wsOfDs(q.dataset_id); const m = members[ws]; const cur = assigneeOf(q);
    if (!assignments) return <span className="muted">…</span>;
    if (!m) return <span className="muted">Loading…</span>;
    if ('err' in m) return <span className="muted" title={m.err}>{cur || 'Access list unavailable'}</span>;
    const known = m.list.some((x) => x.email === cur);
    return (
      <select value={cur} disabled={busyKey === ak(q)} onChange={(e) => void assign(q, e.target.value)} aria-label={`Assign ${q.record_key || '(empty key)'} of ${q.rule_id}`}
        title={m.groups ? `${m.groups} group${m.groups === 1 ? '' : 's'} with access not listed: assign to a person` : 'People with access to this dataset\'s workspace'}
        style={{ width: 170, border: '1px solid var(--line)', borderRadius: 4, padding: '3px 6px', background: '#fff', fontSize: 12 }}>
        <option value="">Unassigned</option>
        {cur && !known && <option value={cur}>{assignments[ak(q)]?.assignedToName || cur} (no access now)</option>}
        {m.list.map((x) => <option key={x.email} value={x.email}>{x.name}{x.email === me ? ' (me)' : ''}</option>)}
      </select>
    );
  };
  const view = (q: QuarantineRow) => {
    let pretty = q.record_json;
    try { pretty = JSON.stringify(JSON.parse(q.record_json), null, 2); } catch { /* keep raw */ }
    d.openDrawer(<>
      <header><h2>{q.record_key}</h2><button className="x" onClick={d.closeDrawer}>×</button></header>
      <div className="body"><div className="facts" style={{ marginBottom: 12 }}><span>Dataset</span><b>{q.dataset_id}</b><span>Rule</span><b>{q.rule_id}</b><span>Reason</span><b>{q.failure_reason}</b></div>
        <pre className="json">{pretty}</pre><p className="muted" style={{ fontSize: 12 }}>Sensitive columns are stored hashed.</p></div>
      <footer><button className="btn" onClick={d.closeDrawer}>Close</button></footer></>);
  };

  return (
    <>
      {/* each label is glued to its dropdown (.fpair), so a narrow window wraps whole filters, never a label alone */}
      <div className="toolbar qfilters">
        <label className="fpair"><span className="muted">Workspace</span>
          <select value={ws} onChange={(e) => { setWs(e.target.value); setLh('ALL'); setDs('ALL'); setRule('ALL'); }}>
            <option value="ALL">All workspaces</option>{wsOptions.map((k) => <option key={k} value={k}>{d.workspaceName(k)}</option>)}</select></label>
        <label className="fpair"><span className="muted">Lakehouse</span>
          <select value={lh} onChange={(e) => { setLh(e.target.value); setDs('ALL'); setRule('ALL'); }}>
            <option value="ALL">All lakehouses</option>{lhOptions.map((k) => <option key={k} value={k}>{k}</option>)}</select></label>
        <label className="fpair"><span className="muted">Dataset</span>
          <select value={ds} onChange={(e) => { setDs(e.target.value); setRule('ALL'); }} style={{ maxWidth: 220 }}>{['ALL', ...inScope.map((x) => x.dataset_id)].map((k) => <option key={k} value={k}>{k === 'ALL' ? 'All datasets' : k}</option>)}</select></label>
        <label className="fpair"><span className="muted">Severity</span>
          <select value={severity} onChange={(e) => { setSeverity(e.target.value); setRule('ALL'); }}>
            <option value="ALL">All severities</option>{['Critical', 'Warning', 'Info'].map((k) => <option key={k}>{k}</option>)}</select></label>
        <label className="fpair"><span className="muted">Rule</span>
          <select value={rule} onChange={(e) => setRule(e.target.value)}><option value="ALL">All rules</option>{rulesWithQ.map((k) => <option key={k}>{k}</option>)}</select></label>
        <label className="fpair"><span className="muted">Assigned</span>
          <select value={assigned} onChange={(e) => setAssigned(e.target.value)} aria-label="Assigned to" style={{ maxWidth: 190 }}>
            <option value="ALL">Anyone</option>
            <option value="ME" disabled={!me}>Assigned to me ({mine})</option>
            <option value="NONE">Unassigned</option>
            {assigneesInScope.map(([email, name]) => <option key={email} value={email}>{name}</option>)}
          </select></label>
      </div>
      <div className="toolbar qsummary">
        <span className="muted">{total.toLocaleString()} records in quarantine · {list.length.toLocaleString()} shown below · {fixed} marked fixed</span>
        <span style={{ flex: 1 }} />
        <button className="btn sm" onClick={() => void applyEditsNow(d.toast, d.reload)}>Apply edits now</button>
      </div>
      {msg && <div className="banner" role="status">{msg}</div>}
      {assignErr && <div className="banner" role="status">Assignments could not be read: {assignErr}</div>}
      <div className="card qtable" style={{ padding: 0 }}>
        <table><thead><tr><th>Status</th><th>Record key</th><th>Dataset</th><th>Rule</th><th>Severity</th><th>Reason</th><th>Record</th><th>Assigned to</th><th>Actions</th></tr></thead>
          <tbody>
            {list.map((q, i) => {
              const st = statusOf(q); const col = d.rules.find((r) => r.rule_id === q.rule_id)?.column_name;
              let rec: Record<string, unknown> = {}; try { rec = JSON.parse(q.record_json); } catch { /* hashed */ }
              const preview = col ? `${col} = ${rec[col] == null ? 'null' : JSON.stringify(rec[col])}` : Object.entries(rec).slice(0, 3).map(([k, v]) => `${k}=${v}`).join(', ');
              return (
                <tr key={`${rk(q)}#${i}`}>{/* a uniqueness rule quarantines every row of a duplicated key */}
                  <td><Badge cls={st}>{st}</Badge>{pending[rk(q)] && <span className="muted" style={{ fontSize: 11 }}> pending sync</span>}</td>
                  <td className="mono nowrap"><b>{q.record_key}</b></td>
                  <td className="clip" title={q.dataset_id}>{q.dataset_id}</td>
                  <td className="nowrap">{q.rule_id}</td><td><Badge cls={sev(q)}>{sev(q)}</Badge></td>
                  <td className="reason">{q.failure_reason}</td>
                  <td className="mono clip" style={{ maxWidth: 190 }} title={preview}><button className="link mono" onClick={() => view(q)}>{preview || 'view'}</button></td>
                  <td>{assignCell(q)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {st === 'New' || st === 'In review'
                      ? <><button className="btn sm" onClick={() => void setStatus(q, 'Fixed')}>Mark fixed</button> {st === 'New' && <button className="btn sm" onClick={() => void setStatus(q, 'In review')}>In review</button>} <button className="btn sm" onClick={() => void setStatus(q, 'Accepted')}>Accept</button></>
                      : <button className="btn sm" onClick={() => void setStatus(q, 'New')}>Undo</button>}
                  </td>
                </tr>
              );
            })}
            {!list.length && <tr><td colSpan={9} className="empty">No quarantined records for this filter.</td></tr>}
          </tbody></table>
      </div>
    </>
  );
}
