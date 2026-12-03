import { useEffect, useState } from 'react';
import { dax, HOME_WORKSPACE_ID, listLakehouses, listLakehouseTables, LAKEHOUSE_NAME, num, runAndWait, saveDatasetEdit, saveRuleEdit, str, type Dataset } from './api';
import { CHECKS } from './catalog';
import { useDq } from './store';
import { Badge, ErrorCard, Loading, StatusBadge, ago, fmt, scoreColor } from './ui';
import { applyEditsNow } from './Rules';

type ProfileCol = { column_name: string; data_type: string; row_count: number; null_pct: number; distinct_count: number; min_value: string; max_value: string };
type Sugg = { check_type: string; column_name: string; severity: string; params: Record<string, unknown>; why: string; on: boolean };

async function loadProfile(datasetId: string): Promise<ProfileCol[]> {
  const id = datasetId.replace(/"/g, '""');
  const rows = await dax(`EVALUATE SELECTCOLUMNS(FILTER(dq_profile, dq_profile[dataset_id] = "${id}" &&
    dq_profile[profiled_at] = CALCULATE(MAX(dq_profile[profiled_at]), dq_profile[dataset_id] = "${id}")),
    "column_name", dq_profile[column_name], "data_type", dq_profile[data_type], "row_count", dq_profile[row_count],
    "null_pct", dq_profile[null_pct], "distinct_count", dq_profile[distinct_count], "min_value", dq_profile[min_value], "max_value", dq_profile[max_value])`);
  return rows.map((r) => ({ column_name: str(r.column_name), data_type: str(r.data_type), row_count: num(r.row_count), null_pct: num(r.null_pct),
    distinct_count: num(r.distinct_count), min_value: str(r.min_value), max_value: str(r.max_value) }));
}

/** Ported from the prototype's suggestRules(), driven by the real dq_profile columns. */
function suggestRules(cols: ProfileCol[]): Sugg[] {
  const out: Omit<Sugg, 'on'>[] = [];
  const rows = cols[0]?.row_count ?? 0;
  cols.forEach((c, i) => {
    const name = c.column_name.toLowerCase();
    if (i === 0 && c.distinct_count === rows && rows > 0) {
      out.push({ check_type: 'not_null', column_name: c.column_name, severity: 'Critical', params: {}, why: 'Looks like the primary key (all values distinct)' });
      out.push({ check_type: 'unique', column_name: c.column_name, severity: 'Critical', params: {}, why: 'All values distinct today' });
      return;
    }
    if (name.endsWith('_id') && c.null_pct > 0) out.push({ check_type: 'not_null', column_name: c.column_name, severity: 'Critical', params: {}, why: `${fmt(c.null_pct, 2)}% nulls found` });
    if (name.includes('gstin')) out.push({ check_type: 'regex', column_name: c.column_name, severity: 'Warning', params: { pattern: '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' }, why: 'GSTIN column detected' });
    if (/amount|price/.test(name)) out.push({ check_type: 'range', column_name: c.column_name, severity: 'Warning', params: { min: 0 }, why: Number(c.min_value) < 0 ? `Negative values found (min ${c.min_value})` : 'Amounts should not be negative' });
    if (name.includes('email')) out.push({ check_type: 'regex', column_name: c.column_name, severity: 'Warning', params: { pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$' }, why: 'Email column detected' });
    if (c.distinct_count > 1 && c.distinct_count <= 12 && !/month|region/.test(name) && !/_id$/.test(name)) out.push({ check_type: 'allowed_values', column_name: c.column_name, severity: 'Warning', params: { values: [] }, why: `Only ${c.distinct_count} distinct values – confirm the list` });
    if (name === 'load_ts') out.push({ check_type: 'freshness', column_name: c.column_name, severity: 'Critical', params: { sla_hours: 24 }, why: 'Load timestamp column' });
  });
  out.push({ check_type: 'row_count_min', column_name: '', severity: 'Critical', params: { min: Math.max(1, Math.floor(rows * 0.5)) }, why: `Today ${rows.toLocaleString()} rows` });
  return out.map((s) => ({ ...s, on: s.check_type !== 'allowed_values' }));
}

export function DatasetsView({ onOpenResults }: { onOpenResults: (id: string) => void }) {
  const d = useDq();

  useEffect(() => {
    const h = (ev: Event) => { if ((ev as CustomEvent).detail.name === 'onboard') d.openDrawer(<Wizard />); };
    window.addEventListener('dq-act', h);
    return () => window.removeEventListener('dq-act', h);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  if (d.loading && !d.datasets.length) return <Loading what="datasets" />;
  if (d.error) return <ErrorCard error={d.error} onRetry={() => void d.reload()} />;

  const profile = (ds: Dataset) => d.openDrawer(<ProfileDrawer ds={ds} />);
  return (
    <>
      <div className="card" style={{ padding: 0 }}>
        <table><thead><tr><th>Dataset</th><th>Workspace</th><th>Lakehouse</th><th>Stage</th><th>Primary key</th><th>Owner</th><th>SLA</th><th>Rules</th><th>DQ score</th><th>Status</th><th>Last run</th><th /></tr></thead>
          <tbody>
            {d.datasets.map((x) => { const e = d.evalDs(x.dataset_id); return (
              <tr key={x.dataset_id} style={x.is_active ? undefined : { opacity: 0.55 }}>
                <td><b>{x.dataset_id}</b>{!x.is_active && <> <Badge cls="neutral">Retired</Badge></>}</td><td>{d.workspaceName(x.workspace_id)}</td><td>{x.lakehouse}</td><td>{x.layer}</td><td className="mono">{x.primary_key}</td>
                <td className="muted">{x.owner_email}</td><td>{x.sla_hours} h</td><td>{d.rules.filter((r) => r.dataset_id === x.dataset_id && r.is_active).length}</td>
                <td><b style={{ color: scoreColor(e.score) }}>{fmt(e.score, 2)}</b></td><td><StatusBadge s={e.status} /></td><td className="muted">{ago(e.latest?.run_date)}</td>
                <td style={{ whiteSpace: 'nowrap' }}><button className="btn sm" onClick={() => profile(x)}>Profile</button> <button className="btn sm" onClick={() => onOpenResults(x.dataset_id)}>Results</button></td>
              </tr>); })}
          </tbody></table>
      </div>
      <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>Datasets are stored in <span className="mono">dq_dataset</span>. Onboarding a table profiles it and suggests rules from the profile.</p>
    </>
  );
}

function ProfileDrawer({ ds }: { ds: Dataset }) {
  const d = useDq();
  const [cols, setCols] = useState<ProfileCol[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { loadProfile(ds.dataset_id).then(setCols).catch((e) => setErr(String(e.message ?? e))); }, [ds.dataset_id]);
  return (
    <>
      <header><h2>Profile · {ds.table_name}</h2><button className="x" onClick={d.closeDrawer}>×</button></header>
      <div className="body">
        {err ? <ErrorCard error={err} /> : cols === null ? <Loading what="latest profile" /> : cols.length ? <ProfileTable cols={cols} /> : <p className="muted">No profile yet. Start one from "Onboard dataset", or run nb_dq_profile for this dataset.</p>}
      </div>
      <footer><button className="btn" onClick={d.closeDrawer}>Close</button></footer>
    </>
  );
}
function ProfileTable({ cols }: { cols: ProfileCol[] }) {
  return (
    <table><thead><tr><th>Column</th><th>Null %</th><th>Distinct</th><th>Min</th><th>Max</th></tr></thead>
      <tbody>{cols.map((c) => <tr key={c.column_name}><td className="mono">{c.column_name}</td><td style={{ color: c.null_pct > 0 ? 'var(--warn)' : 'inherit' }}>{fmt(c.null_pct, 2)}%</td>
        <td>{c.distinct_count.toLocaleString()}</td><td className="mono muted">{c.min_value.slice(0, 19)}</td><td className="mono muted">{c.max_value.slice(0, 19)}</td></tr>)}</tbody></table>
  );
}

function Wizard() {
  const d = useDq();
  const [step, setStep] = useState(1);
  const wsList = d.workspaces.length ? d.workspaces : [{ id: HOME_WORKSPACE_ID, name: 'DQ-Dev' }];
  const [wsId, setWsId] = useState(HOME_WORKSPACE_ID);
  const [lakesByWs, setLakesByWs] = useState<Record<string, { id: string; name: string }[]>>({});
  const [lake, setLake] = useState('');
  const [tablesByLake, setTablesByLake] = useState<Record<string, { schema: string; table: string }[]>>({});
  const [tableKey, setTableKey] = useState('');
  const [layer, setLayer] = useState('');
  const [sla, setSla] = useState(24);
  const [owner, setOwner] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [working, setWorking] = useState(false);
  const [prof, setProf] = useState<ProfileCol[]>([]);
  const [sugg, setSugg] = useState<Sugg[]>([]);

  useEffect(() => {
    if (lakesByWs[wsId]) return;
    let live = true;
    listLakehouses(wsId).then((l) => { if (live) setLakesByWs((m) => ({ ...m, [wsId]: l })); }).catch((e) => { if (live) setErr(`Could not list lakehouses: ${e.message}`); });
    return () => { live = false; };
  }, [wsId]); // eslint-disable-line react-hooks/exhaustive-deps
  // the hub's own lakehouse holds the framework's tables, never business data
  const lakes = (lakesByWs[wsId] ?? []).filter((x) => !(wsId === HOME_WORKSPACE_ID && x.name === LAKEHOUSE_NAME));
  const lakeId = lakes.find((x) => x.name === lake)?.id ?? '';
  const tables = tablesByLake[lakeId] ?? [];
  useEffect(() => {
    if (!lakeId || tablesByLake[lakeId]) return;
    let live = true;
    listLakehouseTables(wsId, lakeId).then((t) => { if (live) setTablesByLake((m) => ({ ...m, [lakeId]: t })); }).catch((e) => { if (live) setErr(`Could not list tables: ${e.message}`); });
    return () => { live = false; };
  }, [lakeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const monitored = new Set(d.datasets.map((x) => `${x.workspace_id || HOME_WORKSPACE_ID}|${x.lakehouse}|${x.schema_name}|${x.table_name}`));
  const choices = tables.filter((t) => !t.table.startsWith('dq_') && !t.schema.startsWith('backup_'));
  const [schema, table] = tableKey ? tableKey.split('|') : ['', ''];
  // dataset name = "<lakehouse>.<table>"; the schema is only added when it is not the default "dbo"
  const datasetId = schema && schema !== 'dbo' ? `${lake}.${schema}.${table}` : `${lake}.${table}`;
  const taken = d.datasets.some((x) => x.dataset_id === datasetId);

  const baseDs = (active: boolean, pk: string): Dataset => ({
    dataset_id: datasetId, lakehouse: lake, schema_name: schema || 'dbo', table_name: table, layer, domain: '', primary_key: pk, owner_email: owner,
    sla_hours: sla, load_date_column: '', pii_columns: '', is_active: active, workspace_id: wsId, lakehouse_id: lakeId,
  });

  const profileIt = async () => {
    setWorking(true); setErr('');
    try {
      setMsg('Saving the dataset (inactive) …'); await saveDatasetEdit(baseDs(false, ''));
      setMsg('Applying edits (nb_dq_config_sync) …'); await runAndWait('nb_dq_config_sync', {}, (s) => setMsg(`Applying edits: ${s}`), 6000).then((j) => { if (j.status !== 'Completed') throw new Error(`Sync ${j.status}: ${j.failureMessage}`); });
      setMsg('Profiling the table (nb_dq_profile) …'); await runAndWait('nb_dq_profile', { dataset_id: datasetId }, (s) => setMsg(`Profiling: ${s}`), 6000).then((j) => { if (j.status !== 'Completed') throw new Error(`Profile ${j.status}: ${j.failureMessage}`); });
      setMsg('Reading the profile …');
      const p = await loadProfile(datasetId);
      if (!p.length) throw new Error('The profile finished but DQ Model returned no rows for it yet. Wait a minute and retry.');
      setProf(p); setSugg(suggestRules(p)); setStep(2); setMsg('');
    } catch (e) { setErr((e as Error).message); setMsg(''); }
    setWorking(false);
  };

  const save = async () => {
    setWorking(true); setErr('');
    try {
      const pk = prof[0]?.distinct_count === prof[0]?.row_count ? prof[0].column_name : '';
      await saveDatasetEdit(baseDs(true, pk));
      const abbr = table.replace(/[^a-zA-Z]/g, '').slice(0, 3).toUpperCase() || 'USR';
      const used = new Set(d.rules.map((r) => r.rule_id));
      let n = 0;
      for (const s of sugg.filter((x) => x.on)) {
        let id = '';
        do { id = `R-${abbr}-${String(++n).padStart(3, '0')}`; } while (used.has(id));
        used.add(id);
        const ck = CHECKS[s.check_type];
        await saveRuleEdit({ rule_id: id, dataset_id: datasetId, column_name: ck.nocol ? '' : s.column_name, dimension: ck.dim, check_type: s.check_type,
          params_json: JSON.stringify(s.params), threshold_pct: ck.table ? 100 : ck.threshold, severity: s.severity, is_active: true,
          description: `${ck.label}${s.column_name ? ` on ${s.column_name}` : ''}`, version: 0 });
      }
      d.closeDrawer();
      await applyEditsNow(d.toast, d.reload);
    } catch (e) { setErr((e as Error).message); setWorking(false); }
  };

  const stepper = ['Choose workspace and table', 'Profile', 'Suggested rules'];
  return (
    <>
      <header><h2>Onboard dataset</h2><button className="x" onClick={d.closeDrawer}>×</button></header>
      <div className="body">
        <div className="steps">{stepper.map((s, i) => <div key={s} className={i + 1 === step ? 'on' : i + 1 < step ? 'done' : ''}>{i + 1}. {s}</div>)}</div>
        {step === 1 && <>
          <div className="field"><label>Workspace</label>
            <select value={wsId} onChange={(e) => { setWsId(e.target.value); setLake(''); setTableKey(''); }} disabled={working}>{wsList.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div>
          <div className="field"><label>Lakehouse</label>
            <select value={lake} onChange={(e) => { setLake(e.target.value); setTableKey(''); }} disabled={working}>
              <option value="">Choose a lakehouse…</option>
              {lakes.map((l) => <option key={l.id}>{l.name}</option>)}
            </select>{!lakes.length && !err && <div className="hint">Loading lakehouses…</div>}</div>
          <div className="field"><label>Table</label>
            <select value={tableKey} onChange={(e) => setTableKey(e.target.value)} disabled={working}>
              <option value="">Choose a table…</option>
              {choices.map((t) => { const m = monitored.has(`${wsId}|${lake}|${t.schema}|${t.table}`); return <option key={`${t.schema}|${t.table}`} value={`${t.schema}|${t.table}`} disabled={m}>{t.schema === 'dbo' ? t.table : `${t.schema}.${t.table}`}{m ? ' (already monitored)' : ''}</option>; })}
            </select>{!choices.length && !err && <div className="hint">Loading tables…</div>}</div>
          <div className="row2">
            <div className="field"><label>Data stage (optional)</label><select value={layer} onChange={(e) => setLayer(e.target.value)}><option value="">None</option>{['Bronze', 'Silver', 'Gold', 'Reference'].map((l) => <option key={l}>{l}</option>)}</select></div>
            <div className="field"><label>Freshness SLA (hours)</label><input type="number" value={sla} onChange={(e) => setSla(Number(e.target.value))} /></div>
          </div>
          <div className="field"><label>Data owner (alerts)</label><input value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="owner@company.com" /></div>
          {table && <div className="hint">Dataset name: <span className="mono">{datasetId}</span>{taken && ' — already monitored'}</div>}
        </>}
        {step === 2 && <><div className="sub" style={{ marginBottom: 10 }}>Profiled {prof[0]?.row_count.toLocaleString()} rows with <span className="mono">nb_dq_profile</span>.</div><ProfileTable cols={prof} /></>}
        {step === 3 && <><div className="sub" style={{ marginBottom: 10 }}>Rules suggested from the profile. Untick any you don&apos;t want; you can edit them later.</div>
          <table><thead><tr><th /><th>Check</th><th>Column</th><th>Severity</th><th>Why</th></tr></thead><tbody>
            {sugg.map((s, i) => <tr key={i}><td><input type="checkbox" checked={s.on} onChange={(e) => setSugg(sugg.map((x, j) => j === i ? { ...x, on: e.target.checked } : x))} aria-label="Use suggestion" /></td>
              <td>{CHECKS[s.check_type].label}</td><td className="mono">{s.column_name || '—'}</td><td><Badge cls={s.severity}>{s.severity}</Badge></td><td className="muted" style={{ fontSize: 12 }}>{s.why}</td></tr>)}</tbody></table></>}
        {msg && <div className="banner" role="status" style={{ marginTop: 12 }}>{msg}</div>}
        {err && <div role="alert" style={{ color: 'var(--bad)', fontSize: 12, marginTop: 10, wordBreak: 'break-word' }}>{err}</div>}
      </div>
      <footer>
        {step === 1 && <><button className="btn" onClick={d.closeDrawer}>Cancel</button><button className="btn pri" disabled={!table || taken || working} onClick={() => void profileIt()}>{working ? 'Working…' : 'Profile table'}</button></>}
        {step === 2 && <><button className="btn" onClick={() => setStep(1)}>Back</button><button className="btn pri" onClick={() => setStep(3)}>Suggest rules</button></>}
        {step === 3 && <><button className="btn" onClick={() => setStep(2)}>Back</button><button className="btn pri" disabled={working} onClick={() => void save()}>Add dataset with {sugg.filter((s) => s.on).length} rules</button></>}
      </footer>
    </>
  );
}

