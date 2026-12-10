import { useState } from 'react';
import { saveRuleEdit, type Rule } from './api';
import { SyncStatus } from './SyncStatus';
import { CHECKS, DIMS, paramText, parseParams } from './catalog';
import { useDq } from './store';
import { Badge, ErrorCard, Loading, TABLE_TYPES } from './ui';
import { useEffect } from 'react';
import { act } from './DqApp';
import { CustomCheckForm } from './CustomChecks';

/**
 * Saves now apply at once (Functions write the live configuration), so "applying" is just a quick reload of the app's data.
 * The DQ tables get the change at the start and end of the next check run (no notebook is started for an edit).
 */
export function applyEditsNow(_toast: (m: string, ms?: number) => void, reload: () => Promise<void>): Promise<void> {
  return reload();
}

let reloadTimer: number | undefined;
/** Reloads shortly after a save (several quick saves cause one reload). */
export function autoSync(_toast: (m: string, ms?: number) => void, reload: () => Promise<void>) {
  window.clearTimeout(reloadTimer);
  reloadTimer = window.setTimeout(() => { void reload(); }, 300);
}

export function RulesView({ dsFilter, setDsFilter }: { dsFilter: string; setDsFilter: (s: string) => void }) {
  const d = useDq();
  const [busy, setBusy] = useState('');
  const [pend, setPend] = useState<Record<string, boolean>>({}); // rule_id -> value just saved, until the reload shows it
  const eff = (r: Rule) => pend[r.rule_id] ?? r.is_active;
  const list = d.rules.filter((r) => dsFilter === 'ALL' || r.dataset_id === dsFilter);

  const openForm = (r?: Rule) => d.openDrawer(r?.check_type === 'multi_table_sql' ? <CustomCheckForm initial={r} />
    : <RuleForm initial={r} defaultDataset={dsFilter !== 'ALL' ? dsFilter : d.datasets[0]?.dataset_id ?? ''} />);

  useEffect(() => {
    const h = (ev: Event) => { if ((ev as CustomEvent).detail.name === 'newrule') openForm(undefined); };
    window.addEventListener('dq-act', h);
    return () => window.removeEventListener('dq-act', h);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  if (d.loading && !d.rules.length) return <Loading what="rules" />;
  if (d.error) return <ErrorCard error={d.error} onRetry={() => void d.reload()} />;


  const toggle = async (r: Rule) => {
    setBusy(r.rule_id);
    try {
      const next = !eff(r);
      await saveRuleEdit({ ...r, is_active: next }, next ? 'Rule activated' : 'Rule retired'); // complete row: the whole rule is saved
      setPend((p) => ({ ...p, [r.rule_id]: next }));
      d.toast(`${r.rule_id} ${next ? 'activated' : 'retired'}.`);
      autoSync(d.toast, async () => { await d.reload(); setPend({}); });
    } catch (e) { d.toast(`Could not save: ${(e as Error).message}`); }
    setBusy('');
  };

  return (
    <>
      <div className="toolbar">
        <span className="muted">Dataset</span>
        <select value={d.datasets.some((x) => x.dataset_id === dsFilter) ? dsFilter : 'ALL'} onChange={(e) => setDsFilter(e.target.value)}
          aria-label="Dataset" style={{ minWidth: 260 }}>
          <option value="ALL">All datasets ({d.datasets.length})</option>
          {[...new Set(d.datasets.map((x) => x.lakehouse))].sort().map((lh) => <optgroup key={lh} label={lh}>
            {d.datasets.filter((x) => x.lakehouse === lh).sort((a, b) => a.dataset_id.localeCompare(b.dataset_id))
              .map((x) => <option key={x.dataset_id} value={x.dataset_id}>{x.dataset_id}{x.layer ? ` · ${x.layer}` : ''}{x.is_active ? '' : ' (inactive)'}</option>)}
          </optgroup>)}
        </select>
        <span style={{ flex: 1 }} /><span className="muted">{list.length} rules · {list.filter(eff).length} active</span>
        <SyncStatus only="rules" />
      </div>
      <div className="card" style={{ padding: 0 }}>
        <table><thead><tr><th>Active</th><th>Rule</th><th>Dataset</th><th>Column</th><th>Dimension</th><th>Check</th><th>Parameters</th><th>Threshold</th><th>Severity</th><th>Last result</th><th /></tr></thead>
          <tbody>
            {list.map((r) => {
              const ev = d.latestResults.find((x) => x.rule_id === r.rule_id && x.dataset_id === r.dataset_id);
              return (
                <tr key={r.rule_id}>
                  <td><button className={`switch ${eff(r) ? 'on' : ''}`} disabled={busy === r.rule_id} onClick={() => void toggle(r)} aria-label={`Toggle ${r.rule_id}`} />
                    {r.pending_sync && !(r.rule_id in pend) && <div className="sync-note" title="Saved and active in the app; the DQ tables get it at the next check run">waiting for sync</div>}</td>
                  <td><b>{r.rule_id}</b><div className="muted" style={{ fontSize: 12 }}>{r.description} · v{r.version}</div></td><td>{r.dataset_id}</td><td className="mono">{r.column_name || '—'}</td>
                  <td>{r.dimension}</td><td>{CHECKS[r.check_type]?.label ?? r.check_type}</td>
                  <td className="mono" style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.params_json}>{paramText(r.params_json)}</td>
                  <td>{TABLE_TYPES.includes(r.check_type) ? 'pass/fail' : `${r.threshold_pct}%`}</td><td><Badge cls={r.severity}>{r.severity}</Badge></td>
                  <td>{!eff(r) ? <Badge cls="neutral">Inactive</Badge> : ev ? (ev.status === 'Pass' ? <Badge cls="pass">Pass</Badge> : <Badge cls="fail">Fail</Badge>) : <Badge cls="neutral">Not run</Badge>}</td>
                  <td><button className="btn sm" onClick={() => openForm(r)}>Edit</button></td>
                </tr>
              );
            })}
          </tbody></table>
      </div>
      <span style={{ display: 'none' }}>{void act}</span>
    </>
  );
}

function RuleForm({ initial, defaultDataset }: { initial?: Rule; defaultDataset: string }) {
  const d = useDq();
  const isNew = !initial;
  const [f, setF] = useState<Rule>(initial ?? {
    rule_id: '', dataset_id: defaultDataset, column_name: '', dimension: 'Completeness', check_type: 'not_null', params_json: '{}',
    threshold_pct: 100, severity: 'Critical', is_active: true, description: '', version: 0,
  });
  const [params, setParams] = useState<Record<string, unknown>>(parseParams(initial?.params_json ?? '{}'));
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const ck = CHECKS[f.check_type];

  const built = () => {
    const out: Record<string, unknown> = {};
    for (const p of ck.params) {
      const v = params[p.k];
      if (v === undefined || v === '' || v === null) continue;
      if (p.num) out[p.k] = Number(v);
      else if (p.list) out[p.k] = Array.isArray(v) ? v : String(v).split(',').map((s) => s.trim()).filter(Boolean);
      else if (p.json) { try { out[p.k] = typeof v === 'string' ? JSON.parse(v) : v; } catch { out[p.k] = '__invalid__'; } }
      else out[p.k] = v;
    }
    return out;
  };

  // A new rule gets a temporary id; the save function replaces it with the next free number of its dataset (e.g. R-BRZ-007).
  const newId = () => `NEW-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.toUpperCase();

  const save = async () => {
    const p = built();
    if (!ck.nocol && !f.column_name.trim()) return setErr('Choose a column.');
    for (const pr of ck.params) if (!pr.optional && (p[pr.k] === undefined)) return setErr(`Enter ${pr.l.toLowerCase()}.`);
    if (Object.values(p).includes('__invalid__')) return setErr('Expected columns must be valid JSON.');
    if (f.check_type === 'regex') { try { new RegExp(String(p.pattern)); } catch { return setErr('Pattern is not a valid regular expression.'); } }
    if (f.threshold_pct < 0 || f.threshold_pct > 100) return setErr('Threshold must be between 0 and 100.');
    const id = isNew ? newId() : f.rule_id;
    setSaving(true);
    try {
      const saved = await saveRuleEdit({
        ...f, rule_id: id, dimension: ck.dim, column_name: ck.nocol ? '' : f.column_name.trim(),
        params_json: JSON.stringify(p), threshold_pct: ck.table ? 100 : Number(f.threshold_pct),
        description: f.description || `${ck.label}${f.column_name ? ` on ${f.column_name}` : ''}`,
      });
      d.closeDrawer();
      d.toast(isNew ? `New rule ${saved} saved.` : `${saved} saved.`);
      autoSync(d.toast, d.reload);
    } catch (e) { setErr(`Could not save: ${(e as Error).message}`); setSaving(false); }
  };

  const ds = d.datasets.find((x) => x.dataset_id === f.dataset_id);
  return (
    <>
      <header><h2>{isNew ? 'New rule' : `Edit rule ${f.rule_id}`}</h2><button className="x" onClick={d.closeDrawer}>×</button></header>
      <div className="body">
        <div className="row2">
          <div className="field"><label>Dataset</label>
            <select value={f.dataset_id} disabled={!isNew} onChange={(e) => setF({ ...f, dataset_id: e.target.value })}>{d.datasets.map((x) => <option key={x.dataset_id}>{x.dataset_id}</option>)}</select></div>
          <div className="field"><label>Check type</label>
            <select value={f.check_type} onChange={(e) => { const c = CHECKS[e.target.value]; setParams({}); setF({ ...f, check_type: e.target.value, threshold_pct: c.threshold, severity: isNew ? c.severity : f.severity }); }}>
              {Object.entries(CHECKS).filter(([k]) => k !== 'multi_table_sql' || f.check_type === k).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></div>
        </div>
        {!ck.nocol && <div className="field"><label>Column{ds ? ` of ${ds.table_name}` : ''}</label>
          <input value={f.column_name} onChange={(e) => setF({ ...f, column_name: e.target.value })} placeholder="column name (comma-separated for unique)" />
          <div className="hint">The engine validates the column when the rule runs.</div></div>}
        {ck.params.map((p) => (
          <div className="field" key={p.k}><label>{p.l}</label>
            {p.options ? (
              <select value={String(params[p.k] ?? p.options[0])} onChange={(e) => setParams({ ...params, [p.k]: e.target.value })}>{p.options.map((o) => <option key={o}>{o}</option>)}</select>
            ) : (
              <input type={p.num ? 'number' : 'text'} step="any" placeholder={p.ph ?? ''}
                value={p.json && typeof params[p.k] === 'object' ? JSON.stringify(params[p.k]) : Array.isArray(params[p.k]) ? (params[p.k] as string[]).join(', ') : String(params[p.k] ?? '')}
                onChange={(e) => setParams({ ...params, [p.k]: e.target.value })} />
            )}
          </div>
        ))}
        <div className="row2">
          <div className="field"><label>Severity</label>
            <select value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })}>{['Critical', 'Warning', 'Info'].map((s) => <option key={s}>{s}</option>)}</select>
            <div className="hint">Critical failures stop the next step.</div></div>
          <div className="field"><label>Pass threshold %</label>
            <input type="number" min={0} max={100} step={0.1} value={f.threshold_pct} disabled={!!ck.table} onChange={(e) => setF({ ...f, threshold_pct: Number(e.target.value) })} />
            <div className="hint">{ck.table ? 'Table checks are pass / fail.' : 'Rule passes when at least this share of rows pass.'}</div></div>
        </div>
        <div className="field"><label>Description</label><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="What the business expects" /></div>
        <div className="field"><label>DQ dimension</label><input value={DIMS.includes(ck.dim) ? ck.dim : ck.dim} disabled /></div>
        <div className="field"><label>Stored as (dq_rule.params_json)</label><pre className="json">{JSON.stringify(built(), null, 1)}</pre></div>
        {err && <div role="alert" style={{ color: 'var(--bad)', fontSize: 12 }}>{err}</div>}
      </div>
      <footer>
        {!isNew && <button className="btn" style={{ marginRight: 'auto', color: 'var(--bad)' }} disabled={saving}
          onClick={() => { setSaving(true); void saveRuleEdit({ ...f, is_active: false }, 'Rule retired').then(() => { d.closeDrawer(); d.toast(`${f.rule_id} retired.`); autoSync(d.toast, d.reload); }).catch((e) => { setErr(String(e.message)); setSaving(false); }); }}>Retire</button>}
        <button className="btn" onClick={d.closeDrawer}>Cancel</button><button className="btn pri" disabled={saving} onClick={() => void save()}>Save rule</button>
      </footer>
    </>
  );
}

