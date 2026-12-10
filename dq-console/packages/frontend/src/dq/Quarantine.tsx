import { useDeferredValue, useEffect, useState } from 'react';
import { highlightParts, searchRank } from './quarantineSearch';

const PAGE = 200;   // quarantined records drawn at a time
import {
  HOME_WORKSPACE_ID, assignRecord, currentUser, listAccessMembers, listAssignments, listSuggestions, loadQuarantine, logAudit, runAndWait,
  saveRemediation, saveRuleEdit, type AccessMember, type Assignment, type QuarantineRow, type Suggestion,
} from './api';
import { NO_SUGGESTION, verdictOf } from './suggestions';
import { useDq } from './store';
import { Badge, ErrorCard, Loading } from './ui';
import { autoSync } from './Rules';
import { SyncStatus } from './SyncStatus';
import { makeMatcher } from './quarantineFilter';
import { FixDrawer, FixesCard, useFixes } from './QuarantineFix';

export function QuarantineView() {
  const d = useDq();
  const [loaded, setLoaded] = useState<{ key: string; rows: QuarantineRow[]; err: string } | null>(null);
  const [ds, setDs] = useState('ALL');
  const [ws, setWs] = useState('ALL');
  const [lh, setLh] = useState('ALL');
  const [severity, setSeverity] = useState('ALL');
  const [rule, setRule] = useState('ALL');
  const [pending, setPending] = useState<Record<string, string>>({}); // key -> status just saved in this session
  const [msg, setMsg] = useState('');
  const [assigned, setAssigned] = useState<'ALL' | 'ME' | 'NONE' | string>('ALL');
  // assignments live in the config database (no Spark job): read once, then updated in place on every change
  const [assignments, setAssignments] = useState<Record<string, Assignment> | null>(null);
  const [assignErr, setAssignErr] = useState('');
  const [members, setMembers] = useState<Record<string, { list: AccessMember[]; groups: number } | { err: string }>>({});
  const [me, setMe] = useState('');
  const [busyKey, setBusyKey] = useState('');
  // previous-stage suggestions, written by the DQ engine for the latest run of each dataset
  const [suggestions, setSuggestions] = useState<Record<string, Suggestion> | null>(null);
  const [accepting, setAccepting] = useState<QuarantineRow | null>(null);
  const { fixes, reload: reloadFixes } = useFixes();
  const [search, setSearch] = useState('');
  const query = useDeferredValue(search);   // the list follows the typing without holding up the input
  // only the first rows are drawn (thousands of rows make every keystroke slow); "Show more" draws the next page
  const [more, setMore] = useState({ q: '', n: PAGE });
  const [sel, setSel] = useState<string[]>([]);   // selected record keys (dataset|rule|key) for a fix of several records

  useEffect(() => {
    let live = true;
    currentUser().then((e) => { if (live) setMe(e); });
    listSuggestions()
      .then((l) => { if (live) setSuggestions(Object.fromEntries(l.map((s) => [`${s.datasetId}|${s.ruleId}|${s.recordKey}`, s]))); })
      .catch(() => { if (live) setSuggestions({}); });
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
  // a status saved in the app shows at once (this session's clicks, then the saved changes not yet in dq_quarantine)
  const waiting = (q: QuarantineRow) => pending[rk(q)] ?? d.statusPending[rk(q)];
  const statusOf = (q: QuarantineRow) => waiting(q) ?? q.remediation_status;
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
  const list = searchRank(scoped.filter(byAssignee), query, (q) => ({
    recordKey: q.record_key, ruleId: q.rule_id, datasetId: q.dataset_id, record: q.record_json,
    labels: [q.failure_reason, statusOf(q), sev(q), assigneeOf(q), assignments?.[ak(q)]?.assignedToName ?? '', suggestions?.[ak(q)]?.suggestion ?? ''],
  }));
  const limit = more.q === query ? more.n : PAGE;   // a new search starts again at the first page
  const drawn = list.slice(0, limit);
  const hl = (text: string) => (query.trim() ? highlightParts(text, query).map((p, i) => (p.hit ? <mark key={i} className="q-hit">{p.text}</mark> : p.text)) : text);
  const mine = me ? scoped.filter((q) => assigneeOf(q) === me).length : 0;
  const assigneesInScope = [...new Map(scoped.map((q) => assignments?.[ak(q)]).filter((a): a is Assignment => !!a && a.assignedTo !== me)
    .map((a) => [a.assignedTo, a.assignedToName || a.assignedTo])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const rulesWithQ = [...new Set(all.filter((q) => matches(q.dataset_id, q.rule_id)).map((q) => q.rule_id))].sort();
  const total = d.qcounts.filter((x) => matches(x.dataset_id, x.rule_id)).reduce((a, b) => a + b.n, 0);
  const fixed = list.filter((q) => statusOf(q) === 'Fixed').length;

  const setStatus = async (q: QuarantineRow, status: string, remarks = '') => {
    try {
      await saveRemediation(q.dataset_id, q.rule_id, q.record_key, status, me || undefined);
      setPending((p) => ({ ...p, [rk(q)]: status }));
      d.toast(`${q.record_key || '(empty key)'} → ${status}.`);
      void logAudit('Quarantine', `Status set to ${status}`, `${q.dataset_id} / ${q.rule_id} / ${q.record_key}`,
        `was ${statusOf(q)}${remarks ? ` · remarks: ${remarks}` : ''}`, 'Saved', q.dataset_id);
      autoSync(d.toast, d.reload);   // a quick reload of the saved changes; no notebook is started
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
        className="assign-sel">
        <option value="">Unassigned</option>
        {cur && !known && <option value={cur}>{assignments[ak(q)]?.assignedToName || cur} (no access now)</option>}
        {m.list.map((x) => <option key={x.email} value={x.email}>{x.name}{x.email === me ? ' (me)' : ''}</option>)}
      </select>
    );
  };
  const openFix = (qs: QuarantineRow[]) => d.openDrawer(<FixDrawer records={qs} suggestions={suggestions} onQueued={() => { setSel([]); reloadFixes(); }} />);
  const fixOf = (q: QuarantineRow) => (fixes ?? []).find((f) => f.datasetId === q.dataset_id && f.recordKey === q.record_key && (f.status === 'Pending' || f.status === 'Undo'));
  const selected = list.filter((q) => sel.includes(rk(q)));
  const allShown = drawn.length > 0 && drawn.every((q) => sel.includes(rk(q)));
  const openSuggestion = (q: QuarantineRow, s: Suggestion) => {
    const v = verdictOf(s.verdict);
    d.openDrawer(<>
      <header><h2>Suggestion · {q.record_key || '(empty key)'}</h2><button className="x" onClick={d.closeDrawer}>×</button></header>
      <div className="body">
        <div style={{ marginBottom: 12 }}><span className={`sg ${v.cls}`}>{v.label}</span></div>
        <p style={{ fontSize: 14, lineHeight: 1.55, marginTop: 0 }}>{s.suggestion}</p>
        <div className="facts" style={{ marginTop: 14 }}>
          <span>This dataset</span><b>{q.dataset_id}</b><span>Previous stage</span><b>{s.previousStage || '—'}</b>
          <span>Rule</span><b>{q.rule_id}</b><span>Value here</span><b className="mono">{s.currentValue || 'empty'}</b>
          <span>Value in previous stage</span><b className="mono">{s.previousValue || (s.verdict === 'created_at_this_stage' ? 'record not found' : 'empty')}</b>
        </div>
        <p className="muted" style={{ fontSize: 12, marginTop: 14 }}>Worked out by the DQ engine during the latest run: the record is looked up by its key in the previous stage and the same rule is applied there.</p>
      </div>
      <footer><button className="btn" onClick={d.closeDrawer}>Close</button></footer></>);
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
          <select value={assigned} onChange={(e) => setAssigned(e.target.value)} aria-label="Assigned to" style={{ maxWidth: 170 }}>
            <option value="ALL">Anyone</option>
            <option value="ME" disabled={!me}>Assigned to me ({mine})</option>
            <option value="NONE">Unassigned</option>
            {assigneesInScope.map(([email, name]) => <option key={email} value={email}>{name}</option>)}
          </select></label>
        <div className="q-search" role="search">
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M10.5 10.5 14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setSearch(''); }}
            placeholder="Search key, rule, value, person…" aria-label="Search the quarantined records" />
          {search && <button className="q-clear" aria-label="Clear the search" onClick={() => setSearch('')}>×</button>}
        </div>
      </div>
      <div className="toolbar qsummary">
        <span className="muted">{total.toLocaleString()} records in quarantine · {list.length.toLocaleString()} shown below{query.trim() ? <> matching <b>“{query.trim()}”</b>, best matches first</> : ''} · {fixed} marked fixed</span>
        <span style={{ flex: 1 }} />
        <SyncStatus only="statuses" />
      </div>
      <FixesCard fixes={fixes} onChange={reloadFixes} />
      {selected.length > 0 && <div className="banner" role="status">{selected.length} record{selected.length === 1 ? '' : 's'} selected · <button className="btn sm pri" onClick={() => openFix(selected)}>Fix selected</button> <button className="link" onClick={() => setSel([])}>clear</button></div>}
      {msg && <div className="banner" role="status">{msg}</div>}
      {assignErr && <div className="banner" role="status">Assignments could not be read: {assignErr}</div>}
      <div className="card qtable" style={{ padding: 0 }}>
        <table><thead><tr><th><input type="checkbox" aria-label="Select all shown" checked={allShown} onChange={(e) => setSel(e.target.checked ? drawn.map(rk) : [])} /></th><th>Status</th><th>Record key</th><th>Dataset</th><th>Rule / reason</th><th>Severity</th><th>Record</th>
          <th title="The engine compares the record with the dataset's previous stage">Suggestion</th><th>Assigned to</th><th>Actions</th></tr></thead>
          <tbody>
            {drawn.map((q, i) => {
              const st = statusOf(q); const col = d.rules.find((r) => r.rule_id === q.rule_id)?.column_name;
              let rec: Record<string, unknown> = {}; try { rec = JSON.parse(q.record_json); } catch { /* hashed */ }
              const preview = col ? `${col} = ${rec[col] == null ? 'null' : JSON.stringify(rec[col])}` : Object.entries(rec).slice(0, 3).map(([k, v]) => `${k}=${v}`).join(', ');
              return (
                <tr key={`${rk(q)}#${i}`}>{/* a uniqueness rule quarantines every row of a duplicated key */}
                  <td><input type="checkbox" aria-label={`Select ${q.record_key}`} checked={sel.includes(rk(q))} onChange={(e) => setSel(e.target.checked ? [...sel, rk(q)] : sel.filter((x) => x !== rk(q)))} /></td>
                  <td><Badge cls={st}>{st}</Badge>{waiting(q) && waiting(q) !== q.remediation_status && <div className="sync-note" title="Saved; the DQ tables get it at the next check run">waiting for sync</div>}</td>
                  <td className="mono nowrap"><b>{hl(q.record_key)}</b></td>
                  <td className="clip" title={q.dataset_id}>{hl(q.dataset_id)}</td>
                  <td className="reason"><b className="nowrap">{hl(q.rule_id)}</b><div className="muted cell2">{q.failure_reason}</div></td>
                  <td><Badge cls={sev(q)}>{sev(q)}</Badge></td>
                  <td className="mono clip" style={{ maxWidth: 180 }} title={preview}><button className="link mono" onClick={() => view(q)}>{preview || 'view'}</button></td>
                  <td className="sugg">{(() => {
                    if (!suggestions) return <span className="muted">…</span>;
                    const s = suggestions[ak(q)];
                    if (!s) return <span className="muted" title={NO_SUGGESTION}>No comparison</span>;
                    const v = verdictOf(s.verdict);
                    return <button className="sg-btn" onClick={() => openSuggestion(q, s)} title={s.suggestion}>
                      <span className={`sg ${v.cls}`}>{v.label}</span><span className="sg-text">{s.suggestion}</span></button>;
                  })()}</td>
                  <td>{assignCell(q)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {(st === 'New' || st === 'In review') && (fixOf(q) ? <Badge cls="In review">fix queued</Badge> : <button className="btn sm" title="Correct this record's value" onClick={() => openFix([q])}>Fix</button>)}{' '}
                    {st === 'New' || st === 'In review'
                      ? <><button className="btn sm" onClick={() => void setStatus(q, 'Fixed')}>Mark fixed</button> {st === 'New' && <button className="btn sm" onClick={() => void setStatus(q, 'In review')}>In review</button>} <button className="btn sm" onClick={() => setAccepting(q)}>Accept</button></>
                      : <button className="btn sm" onClick={() => void setStatus(q, 'New')}>Undo</button>}
                  </td>
                </tr>
              );
            })}
            {!list.length && <tr><td colSpan={10} className="empty">{query.trim() ? <>No quarantined record matches <b>“{query.trim()}”</b>. <button className="link" onClick={() => setSearch('')}>Clear the search</button></> : 'No quarantined records for this filter.'}</td></tr>}
          </tbody></table>
        {list.length > drawn.length && (
          <div className="q-more">
            <span className="muted">Showing {drawn.length.toLocaleString()} of {list.length.toLocaleString()}{query.trim() ? ' matches' : ' records'}</span>
            <button className="btn sm" onClick={() => setMore({ q: query, n: limit + PAGE })}>Show {Math.min(PAGE, list.length - drawn.length).toLocaleString()} more</button>
            <button className="btn sm" onClick={() => setMore({ q: query, n: list.length })}>Show all</button>
          </div>
        )}
      </div>
      {accepting && <AcceptDialog q={accepting} onClose={() => setAccepting(null)}
        onAccept={async (remarks, retire) => {
          const q = accepting;
          await setStatus(q, 'Accepted', remarks);
          if (retire) {
            const r = d.rules.find((x) => x.rule_id === q.rule_id);
            if (r?.is_active) {
              try { await saveRuleEdit({ ...r, is_active: false }, 'Rule retired'); d.toast(`${q.record_key} accepted · ${r.rule_id} retire saved · applying…`); }
              catch (e) { d.toast(`Accepted, but the rule could not be retired: ${(e as Error).message}`, 8000); }
            }
          }
          setAccepting(null);
        }} />}
    </>
  );
}

/** Accepting a failed record: remarks are required, and retiring the rule is offered (a rule whose failures get accepted is often wrong). */
function AcceptDialog({ q, onClose, onAccept }: { q: QuarantineRow; onClose: () => void; onAccept: (remarks: string, retire: boolean) => Promise<void> }) {
  const d = useDq();
  const rule = d.rules.find((x) => x.rule_id === q.rule_id);
  const [remarks, setRemarks] = useState('');
  const [retire, setRetire] = useState(false);
  const [busy, setBusy] = useState(false);
  const ok = remarks.trim().length >= 5;
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [busy, onClose]);
  return (
    <div className="modal-scrim" onClick={() => !busy && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="accept-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="accept-title">Accept failed record {q.record_key || '(empty key)'}</h2>
        <div className="facts" style={{ marginBottom: 14 }}>
          <span>Dataset</span><b>{q.dataset_id}</b><span>Rule</span><b>{q.rule_id}{rule?.description ? ` · ${rule.description}` : ''}</b><span>Reason</span><b>{q.failure_reason}</b>
        </div>
        <div className="field"><label htmlFor="accept-remarks">Remarks (required)</label>
          <textarea id="accept-remarks" autoFocus rows={3} value={remarks} onChange={(e) => setRemarks(e.target.value)} disabled={busy}
            placeholder="Why is this record acceptable as it is? For example: confirmed with the business, a known exception." /></div>
        {!ok && remarks.length > 0 && <div className="hint" style={{ color: 'var(--bad)', marginTop: -6 }}>Please write at least a few words.</div>}
        {rule?.is_active && <div className="suggest-box">
          <b>Suggestion: deactivate rule {rule.rule_id}?</b>
          <div className="muted" style={{ margin: '4px 0 8px' }}>If records failing this rule are acceptable, the rule may be too strict. Deactivating it stops the check (it can be activated again on the Rules page).</div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 400 }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={retire} onChange={(e) => setRetire(e.target.checked)} disabled={busy} /> Also deactivate rule {rule.rule_id}</label>
        </div>}
        <div className="modal-actions">
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn pri" disabled={!ok || busy} onClick={() => { setBusy(true); void onAccept(remarks.trim(), retire).finally(() => setBusy(false)); }}>
            {busy ? 'Saving…' : retire ? 'Accept and deactivate rule' : 'Accept record'}</button>
        </div>
      </div>
    </div>
  );
}
