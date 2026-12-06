import { useEffect, useState } from 'react';
import { dax, HOME_WORKSPACE_ID, listLakehouses, listLakehouseTables, LAKEHOUSE_NAME, num, runAndWait, saveDatasetEdit, saveRuleEdit, str, type Dataset } from './api';
import { CHECKS } from './catalog';
import { applicableRules, ONBOARDING_TEMPLATES, stageOf, type Instance } from './stageRules';
import { useDq } from './store';
import { Badge, ErrorCard, Loading, StatusBadge, ago, fmt, scoreColor } from './ui';
import { applyEditsNow } from './Rules';

type ProfileCol = { column_name: string; data_type: string; row_count: number; null_pct: number; distinct_count: number; min_value: string; max_value: string; top_values: string; top_patterns: string };
type RuleChoice = Instance & { on: boolean; severity: string; threshold: number };

async function loadProfile(datasetId: string): Promise<ProfileCol[]> {
  const id = datasetId.replace(/"/g, '""');
  const rows = await dax(`EVALUATE SELECTCOLUMNS(FILTER(dq_profile, dq_profile[dataset_id] = "${id}" &&
    dq_profile[profiled_at] = CALCULATE(MAX(dq_profile[profiled_at]), dq_profile[dataset_id] = "${id}")),
    "column_name", dq_profile[column_name], "data_type", dq_profile[data_type], "row_count", dq_profile[row_count],
    "null_pct", dq_profile[null_pct], "distinct_count", dq_profile[distinct_count], "min_value", dq_profile[min_value], "max_value", dq_profile[max_value],
    "top_values", dq_profile[top_values], "top_patterns", dq_profile[top_patterns])`);
  return rows.map((r) => ({ column_name: str(r.column_name), data_type: str(r.data_type), row_count: num(r.row_count), null_pct: num(r.null_pct),
    distinct_count: num(r.distinct_count), min_value: str(r.min_value), max_value: str(r.max_value), top_values: str(r.top_values), top_patterns: str(r.top_patterns) }));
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
                <td style={{ whiteSpace: 'nowrap', opacity: 1 }}><button className="btn sm" onClick={() => profile(x)}>Profile</button> <button className="btn sm" onClick={() => d.openDrawer(<EditDatasetDrawer ds={x} />)}>Edit</button> <button className="btn sm" onClick={() => d.openDrawer(<DeleteDatasetDrawer ds={x} />)}>Delete</button> <button className="btn sm" onClick={() => onOpenResults(x.dataset_id)}>Results</button></td>
              </tr>); })}
          </tbody></table>
      </div>
      <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>Datasets are stored in <span className="mono">dq_dataset</span>. Onboarding a table profiles it and suggests rules from the profile.</p>
    </>
  );
}

function EditDatasetDrawer({ ds }: { ds: Dataset }) {
  const d = useDq();
  const [owner, setOwner] = useState(ds.owner_email); const [sla, setSla] = useState(ds.sla_hours);
  const [layer, setLayer] = useState(ds.layer || ''); const [pk, setPk] = useState(ds.primary_key);
  const [pii, setPii] = useState(ds.pii_columns); const [active, setActive] = useState(ds.is_active); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const save = async () => { setBusy(true); setErr(''); try {
    await saveDatasetEdit({ ...ds, owner_email: owner, sla_hours: sla, layer, primary_key: pk, pii_columns: pii, is_active: active });
    d.closeDrawer(); await applyEditsNow(d.toast, d.reload);
  } catch (e) { setErr((e as Error).message); setBusy(false); } };
  return <><header><h2>Edit dataset</h2><button className="x" onClick={d.closeDrawer}>×</button></header><div className="body">
    <div className="facts"><span>Dataset</span><b>{ds.dataset_id}</b><span>Table</span><b>{ds.table_name}</b></div>
    <div className="field"><label>Owner</label><input value={owner} onChange={(e) => setOwner(e.target.value)} /></div>
    <div className="row2"><div className="field"><label>Data stage</label><select value={layer} onChange={(e) => setLayer(e.target.value)}><option value="">None</option>{['Bronze', 'Silver', 'Gold', 'Reference'].map((x) => <option key={x}>{x}</option>)}</select></div><div className="field"><label>SLA hours</label><input type="number" min={1} value={sla} onChange={(e) => setSla(Number(e.target.value))} /></div></div>
    <div className="field"><label>Primary-key columns</label><input value={pk} onChange={(e) => setPk(e.target.value)} placeholder="column_a,column_b" /></div>
    <div className="field"><label>PII columns</label><input value={pii} onChange={(e) => setPii(e.target.value)} placeholder="email,phone" /></div>
    <div className="field"><label>Is active</label><div className="row2" style={{ alignItems: 'center' }}>
      <button type="button" className={`switch ${active ? 'on' : ''}`} aria-pressed={active} aria-label="Toggle dataset active state" onClick={() => setActive(!active)} disabled={busy} />
      <span className="muted">{active ? 'Active — included in scheduled checks' : 'Inactive — excluded from scheduled checks'}</span>
    </div></div>
    {err && <div role="alert" style={{ color: 'var(--bad)' }}>{err}</div>}
  </div><footer><button className="btn" onClick={d.closeDrawer}>Cancel</button><button className="btn pri" disabled={busy || (active && !pk.trim())} onClick={() => void save()}>{busy ? 'Saving…' : 'Save changes'}</button></footer></>;
}

function DeleteDatasetDrawer({ ds }: { ds: Dataset }) {
  const d = useDq(); const [history, setHistory] = useState(false); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const retire = async () => { setBusy(true); try { await saveDatasetEdit(ds, undefined, 'retire'); d.closeDrawer(); await applyEditsNow(d.toast, d.reload); } catch (e) { setErr((e as Error).message); setBusy(false); } };
  const remove = async () => { setBusy(true); try { await saveDatasetEdit(ds, undefined, 'delete', history); d.hideDataset(ds.dataset_id); d.closeDrawer(); await applyEditsNow(d.toast, d.reload); } catch (e) { setErr((e as Error).message); setBusy(false); } };
  return <><header><h2>Remove dataset</h2><button className="x" onClick={d.closeDrawer}>×</button></header><div className="body"><p>Choose whether to retire <b>{ds.dataset_id}</b> or permanently delete its registry and rules.</p><p className="muted">Retiring keeps the run history. Permanent deletion removes the dataset and rules. History is retained unless selected below.</p><label><input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} /> Also delete run history, results, quarantine, profiles and scores</label>{err && <div role="alert" style={{ color: 'var(--bad)', marginTop: 10 }}>{err}</div>}</div><footer><button className="btn" onClick={d.closeDrawer}>Cancel</button><button className="btn" disabled={busy} onClick={() => void retire()}>Retire</button><button className="btn danger" disabled={busy} onClick={() => void remove()}>Delete permanently</button></footer></>;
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
    <table><thead><tr><th>Column</th><th>Type</th><th>Rows</th><th>Null %</th><th>Distinct</th><th>Min</th><th>Max</th></tr></thead>
      <tbody>{cols.map((c) => <tr key={c.column_name}><td className="mono">{c.column_name}</td><td>{c.data_type}</td><td>{c.row_count.toLocaleString()}</td><td style={{ color: c.null_pct > 0 ? 'var(--warn)' : 'inherit' }}>{fmt(c.null_pct, 2)}%</td>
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
  const [isActive, setIsActive] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [working, setWorking] = useState(false);
  const [prof, setProf] = useState<ProfileCol[]>([]);
  const [pk, setPk] = useState<string[]>([]);
  const [pii, setPii] = useState<string[]>([]);
  const [ruleChoices, setRuleChoices] = useState<RuleChoice[]>([]);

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
    sla_hours: sla, load_date_column: '', pii_columns: pii.join(','), is_active: active, workspace_id: wsId, lakehouse_id: lakeId,
  });

  const buildChoices = (columns: ProfileCol[], selectedPk: string[], selectedPii: string[]) => {
    const instances = applicableRules(ONBOARDING_TEMPLATES, columns, {
      pk: selectedPk, pii: selectedPii, load_date_column: '', layer,
    });
    return instances.map((i) => ({ ...i, on: true, severity: i.template.default_severity, threshold: i.template.default_threshold }));
  };

  const profileIt = async () => {
    setWorking(true); setErr('');
    try {
      setMsg('Saving the dataset (inactive) …'); await saveDatasetEdit(baseDs(false, ''));
      setMsg('Applying edits (nb_dq_config_sync) …'); await runAndWait('nb_dq_config_sync', {}, (s) => setMsg(`Applying edits: ${s}`), 6000).then((j) => { if (j.status !== 'Completed') throw new Error(`Sync ${j.status}: ${j.failureMessage}`); });
      setMsg('Profiling the table (nb_dq_profile) …'); await runAndWait('nb_dq_profile', { dataset_id: datasetId }, (s) => setMsg(`Profiling: ${s}`), 6000).then((j) => { if (j.status !== 'Completed') throw new Error(`Profile ${j.status}: ${j.failureMessage}`); });
      setMsg('Reading the profile …');
      const p = await loadProfile(datasetId);
      if (!p.length) throw new Error('The profile finished but DQ Model returned no rows for it yet. Wait a minute and retry.');
      const suggestedPk = p.find((c) => c.row_count > 0 && c.distinct_count === c.row_count)?.column_name;
      const nextPk = suggestedPk ? [suggestedPk] : [];
      setProf(p); setPk(nextPk); setPii([]); setRuleChoices([]); setStep(2); setMsg('');
    } catch (e) { setErr((e as Error).message); setMsg(''); }
    setWorking(false);
  };

  const save = async () => {
    setWorking(true); setErr('');
    try {
      await saveDatasetEdit(baseDs(isActive, pk.join(',')));
      for (const [i, s] of ruleChoices.filter((x) => x.on).entries()) {
        const ck = CHECKS[s.template.check_type];
        await saveRuleEdit({ rule_id: `NEW-${s.template.template_id}-${i + 1}`, dataset_id: datasetId, column_name: ck?.nocol ? '' : s.column,
          dimension: ck?.dim ?? 'Validity', check_type: s.template.check_type, params_json: JSON.stringify(s.params), threshold_pct: s.threshold,
          severity: s.severity, is_active: true, description: s.template.description, version: 0 });
      }
      d.closeDrawer();
      await applyEditsNow(d.toast, d.reload);
    } catch (e) { setErr((e as Error).message); setWorking(false); }
  };

  const stepper = ['Choose workspace and table', 'Profile and columns', 'Stage rules'];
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
          <div className="field"><label>Is active</label><div className="row2" style={{ alignItems: 'center' }}>
            <button type="button" className={`switch ${isActive ? 'on' : ''}`} aria-pressed={isActive} aria-label="Toggle dataset active state" onClick={() => setIsActive(!isActive)} disabled={working} />
            <span className="muted">{isActive ? 'Active — included in scheduled checks' : 'Inactive — onboarding remains safe until activated'}</span>
          </div></div>
          {table && <div className="hint">Dataset name: <span className="mono">{datasetId}</span>{taken && ' — already monitored'}</div>}
        </>}
        {step === 2 && <><div className="sub" style={{ marginBottom: 10 }}>Profiled {prof[0]?.row_count.toLocaleString()} rows. Select at least one primary-key column. PII columns are hashed in quarantine.</div>
          <table><thead><tr><th>Primary key</th><th>PII</th><th>Column</th><th>Type</th><th>Rows</th><th>Null %</th><th>Distinct</th><th>Min</th><th>Max</th></tr></thead><tbody>
            {prof.map((c) => <tr key={c.column_name}><td><input type="checkbox" checked={pk.includes(c.column_name)} onChange={(e) => setPk(e.target.checked ? [...pk, c.column_name] : pk.filter((x) => x !== c.column_name))} aria-label={`Primary key ${c.column_name}`} /></td>
              <td><input type="checkbox" checked={pii.includes(c.column_name)} onChange={(e) => setPii(e.target.checked ? [...pii, c.column_name] : pii.filter((x) => x !== c.column_name))} aria-label={`PII ${c.column_name}`} /></td>
              <td className="mono">{c.column_name}</td><td>{c.data_type}</td><td>{c.row_count.toLocaleString()}</td><td>{fmt(c.null_pct, 2)}%</td><td>{c.distinct_count.toLocaleString()}</td><td className="mono muted">{c.min_value.slice(0, 19)}</td><td className="mono muted">{c.max_value.slice(0, 19)}</td></tr>)}</tbody></table></>}
        {step === 3 && <><div className="sub" style={{ marginBottom: 10 }}>Applicable {stageOf(layer)} rules. Review each rule, severity, and threshold before saving.</div>
          <table><thead><tr><th /><th>Rule</th><th>Column</th><th>Severity</th><th>Threshold %</th><th>Description</th></tr></thead><tbody>
            {ruleChoices.map((s, i) => <tr key={s.key}><td><input type="checkbox" checked={s.on} onChange={(e) => setRuleChoices(ruleChoices.map((x, j) => j === i ? { ...x, on: e.target.checked } : x))} aria-label="Use rule" /></td>
              <td className="mono">{s.template.check_type}</td><td className="mono">{s.column || '—'}</td><td><select value={s.severity} onChange={(e) => setRuleChoices(ruleChoices.map((x, j) => j === i ? { ...x, severity: e.target.value } : x))}><option>Critical</option><option>Warning</option><option>Info</option></select></td>
              <td><input type="number" min={0} max={100} value={s.threshold} onChange={(e) => setRuleChoices(ruleChoices.map((x, j) => j === i ? { ...x, threshold: Number(e.target.value) } : x))} style={{ width: 80 }} /></td><td className="muted">{s.template.description}</td></tr>)}</tbody></table>
          <div className="hint" style={{ marginTop: 12 }}>{isActive ? 'This dataset will be active after saving.' : 'This dataset will remain inactive after saving.'}</div></>}
        {msg && <div className="banner" role="status" style={{ marginTop: 12 }}>{msg}</div>}
        {err && <div role="alert" style={{ color: 'var(--bad)', fontSize: 12, marginTop: 10, wordBreak: 'break-word' }}>{err}</div>}
      </div>
      <footer>
        {step === 1 && <><button className="btn" onClick={d.closeDrawer}>Cancel</button><button className="btn pri" disabled={!table || taken || working} onClick={() => void profileIt()}>{working ? 'Working…' : 'Profile table'}</button></>}
        {step === 2 && <><button className="btn" onClick={() => setStep(1)}>Back</button><button className="btn pri" disabled={!pk.length} onClick={() => { setRuleChoices(buildChoices(prof, pk, pii)); setStep(3); }}>Choose rules</button></>}
        {step === 3 && <><button className="btn" onClick={() => setStep(2)}>Back</button><button className="btn pri" disabled={working} onClick={() => void save()}>Add dataset with {ruleChoices.filter((s) => s.on).length} rules</button></>}
      </footer>
    </>
  );
}

