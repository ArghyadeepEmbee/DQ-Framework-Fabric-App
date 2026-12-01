import { useEffect, useState } from 'react';
import { loadQuarantine, runAndWait, saveRemediation, type QuarantineRow } from './api';
import { useDq } from './store';
import { Badge, ErrorCard, Loading } from './ui';
import { applyEditsNow, autoSync } from './Rules';

export function QuarantineView() {
  const d = useDq();
  const [loaded, setLoaded] = useState<{ key: string; rows: QuarantineRow[]; err: string } | null>(null);
  const [ds, setDs] = useState('ALL');
  const [rule, setRule] = useState('ALL');
  const [pending, setPending] = useState<Record<string, string>>({}); // key -> status saved, waiting for sync
  const [msg, setMsg] = useState('');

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
  const list = all.filter((q) => (ds === 'ALL' || q.dataset_id === ds) && (rule === 'ALL' || q.rule_id === rule));
  const rulesWithQ = [...new Set(all.filter((q) => ds === 'ALL' || q.dataset_id === ds).map((q) => q.rule_id))].sort();
  const total = d.qcounts.filter((x) => ds === 'ALL' || x.dataset_id === ds).reduce((a, b) => a + b.n, 0);
  const fixed = all.filter((q) => statusOf(q) === 'Fixed').length;
  const sev = (q: QuarantineRow) => d.rules.find((r) => r.rule_id === q.rule_id)?.severity ?? '';

  const setStatus = async (q: QuarantineRow, status: string) => {
    try {
      await saveRemediation(q.dataset_id, q.rule_id, q.record_key, status);
      setPending((p) => ({ ...p, [rk(q)]: status }));
      d.toast(`${q.record_key} → ${status} · applying…`);
      autoSync(d.toast, d.reload);
    } catch (e) { d.toast(`Could not save: ${(e as Error).message}`); }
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
      <div className="toolbar">
        <span className="muted">Dataset</span>
        <select value={ds} onChange={(e) => { setDs(e.target.value); setRule('ALL'); }}>{['ALL', ...d.datasets.map((x) => x.dataset_id)].map((k) => <option key={k} value={k}>{k === 'ALL' ? 'All datasets' : k}</option>)}</select>
        <span className="muted">Rule</span>
        <select value={rule} onChange={(e) => setRule(e.target.value)}><option value="ALL">All rules</option>{rulesWithQ.map((k) => <option key={k}>{k}</option>)}</select>
        <span style={{ flex: 1 }} />
        <span className="muted">{total.toLocaleString()} records in quarantine · showing up to 200 · {fixed} marked fixed</span>
        <button className="btn sm" onClick={() => void applyEditsNow(d.toast, d.reload)}>Apply edits now</button>
      </div>
      {msg && <div className="banner" role="status">{msg}</div>}
      <div className="card" style={{ padding: 0 }}>
        <table><thead><tr><th>Status</th><th>Record key</th><th>Dataset</th><th>Rule</th><th>Severity</th><th>Reason</th><th>Record</th><th>Actions</th></tr></thead>
          <tbody>
            {list.map((q) => {
              const st = statusOf(q); const col = d.rules.find((r) => r.rule_id === q.rule_id)?.column_name;
              let rec: Record<string, unknown> = {}; try { rec = JSON.parse(q.record_json); } catch { /* hashed */ }
              const preview = col ? `${col} = ${rec[col] == null ? 'null' : JSON.stringify(rec[col])}` : Object.entries(rec).slice(0, 3).map(([k, v]) => `${k}=${v}`).join(', ');
              return (
                <tr key={rk(q)}>
                  <td><Badge cls={st}>{st}</Badge>{pending[rk(q)] && <span className="muted" style={{ fontSize: 11 }}> pending sync</span>}</td>
                  <td className="mono"><b>{q.record_key}</b></td><td>{q.dataset_id}</td><td>{q.rule_id}</td><td><Badge cls={sev(q)}>{sev(q)}</Badge></td><td>{q.failure_reason}</td>
                  <td className="mono" style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><button className="link mono" onClick={() => view(q)}>{preview || 'view'}</button></td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {st === 'New' || st === 'In review'
                      ? <><button className="btn sm" onClick={() => void setStatus(q, 'Fixed')}>Mark fixed</button> {st === 'New' && <button className="btn sm" onClick={() => void setStatus(q, 'In review')}>In review</button>} <button className="btn sm" onClick={() => void setStatus(q, 'Accepted')}>Accept</button></>
                      : <button className="btn sm" onClick={() => void setStatus(q, 'New')}>Undo</button>}
                  </td>
                </tr>
              );
            })}
            {!list.length && <tr><td colSpan={8} className="empty">No quarantined records for this filter.</td></tr>}
          </tbody></table>
      </div>
    </>
  );
}
