import { useEffect, useMemo, useState } from 'react';
import {
  HOME_WORKSPACE_ID, LAKEHOUSE_NAME, listLakehouses, listLakehouseTables, loadProfile, loadStandardRules, profileTable, requestDatasetDelete, runChecks, runWithRetry, utcMs,
  saveDatasetEdit, saveRuleEdit, type Dataset, listAccessMembers, listDatasetSettings, saveDatasetSettings, type AccessMember, type DatasetSetting,
} from './api';
import { SyncStatus } from './SyncStatus';
import { suggestRules, type Suggested } from './ruleSuggest';

/** Picks a person who has a role in the dataset's workspace; an address saved earlier stays selectable even if it has no role now. */
function PersonPick({ label, value, onChange, people, disabled }: { label: string; value: string; onChange: (v: string) => void; people?: AccessMember[]; disabled?: boolean }) {
  const known = !value || (people ?? []).some((p) => p.email === value.toLowerCase());
  return (
    <div className="field"><label>{label}</label>
      <select value={value.toLowerCase()} onChange={(e) => onChange(e.target.value)} disabled={disabled || !people}>
        <option value="">{people ? 'Not set' : 'Loading people…'}</option>
        {!known && <option value={value.toLowerCase()}>{value} (no role in the workspace)</option>}
        {(people ?? []).map((p) => <option key={p.email} value={p.email}>{p.name} · {p.email}</option>)}
      </select></div>
  );
}
import { useDq } from './store';
import { Badge, ErrorCard, Loading, StatusBadge, ago, fmt, scoreColor } from './ui';
import { applyEditsNow } from './Rules';
import { CHECKS } from './catalog';
import {
  CUSTOM_PREFIX, STAGES, assignmentsFromRules, buildCustomParams, customChecks, defaultValues, fitsColumn, isCustomRule, libraryFor, libraryStage, parseInputs,
  pickParams, planRuleEdits, ruleIdMaker, stageLabel, stdOf, typeClass, unavailableReason, type Assignment, type ColInfo, type CustomDef, type StdRule,
} from './stdRules';

const split = (s: string) => (s || '').split(',').map((x) => x.trim()).filter(Boolean);
const SEVERITIES = ['Critical', 'Warning', 'Info'];
/** "06 Dec 2026, 16:11" in the viewer's time zone for a UTC timestamp; "—" when unknown. */
function onboardedText(ts?: string): string {
  const t = utcMs(ts);
  if (Number.isNaN(t)) return '—';
  return new Date(t).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
/** "12 min ago" for a dq_profile.profiled_at (written by Spark in UTC, without a zone suffix). */
function profiledAgo(ts?: string): string {
  if (!ts) return 'earlier';
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(ts) ? ts : `${ts}Z`);
  if (Number.isNaN(t)) return 'earlier';
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
}

export function DatasetsView({ onOpenResults }: { onOpenResults: (id: string) => void }) {
  const d = useDq();
  const [sel, setSel] = useState<string[]>([]);
  const [queued, setQueued] = useState<Record<string, string>>({});   // dataset_id -> "Retiring…" / "Checking…" while a job runs
  const [checking, setChecking] = useState(false);
  const [runDate, setRunDate] = useState('');
  const mark = (ids: string[], label: string | null) => setQueued((q) => {
    const n = { ...q };
    for (const i of ids) { if (label) n[i] = label; else delete n[i]; }
    return n;
  });

  useEffect(() => {
    const h = (ev: Event) => { if ((ev as CustomEvent).detail.name === 'onboard') d.openDrawer(<DatasetWizard key={`new-${Date.now()}`} />); };
    window.addEventListener('dq-act', h);
    return () => window.removeEventListener('dq-act', h);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  if (d.loading && !d.datasets.length) return <Loading what="datasets" />;
  if (d.error) return <ErrorCard error={d.error} onRetry={() => void d.reload()} />;

  const activate = async (x: Dataset) => {
    if (!split(x.primary_key).length) { d.toast('Set a primary key first: open Edit, choose the key on the Profile step, and save as active.', 7000); return; }
    mark([x.dataset_id], 'Activating…');
    try { await saveDatasetEdit({ ...x, is_active: true }, 'Dataset activated'); await applyEditsNow(d.toast, d.reload); d.toast(`${x.dataset_id} activated.`); }
    catch (e) { d.toast(`Could not activate: ${(e as Error).message}`, 10000); }
    finally { mark([x.dataset_id], null); }
  };
  /** Checks of every chosen active dataset in ONE job; the rows show "Checking…" until it ends. */
  const runSelected = async (list: Dataset[]) => {
    const ids = list.filter((x) => x.is_active).map((x) => x.dataset_id);
    if (!ids.length || checking) return;
    setChecking(true); mark(ids, 'Checking…'); setSel([]);
    const label = `Checking ${ids.length} dataset${ids.length === 1 ? '' : 's'}${runDate ? ` for ${runDate}` : ''}`;
    try {
      const j = await runChecks(ids, runDate, (s) => d.toast(`${label} in one run (nb_dq_run_selected): ${s} · you can keep working`, 600000));
      if (j.status !== 'Completed') d.toast(`${label} ${j.status}${j.failureMessage ? `: ${j.failureMessage}` : ''}`, 12000);
      else {
        await new Promise((r) => setTimeout(r, 6000));          // the DQ Model picks up the new results
        await d.reload();
        d.toast(`${label}: done. The DQ score, Status and Last run columns show the new results.`, 6000);
      }
    } catch (e) { d.toast(`Could not run the checks: ${(e as Error).message}`, 10000); }
    finally { mark(ids, null); setChecking(false); }
  };
  const visible = d.datasets.filter((x) => !queued[x.dataset_id]);
  const chosen = d.datasets.filter((x) => sel.includes(x.dataset_id) && !queued[x.dataset_id]);
  const allOn = visible.length > 0 && visible.every((x) => sel.includes(x.dataset_id));
  const toggle = (id: string, on: boolean) => setSel((s) => (on ? [...s, id] : s.filter((x) => x !== id)));
  const open = (kind: 'retire' | 'delete', list: Dataset[]) => d.openDrawer(
    <BulkDrawer key={`${kind}-${list.map((x) => x.dataset_id).join(',')}`} kind={kind} list={list}
      onQueued={(ids) => { if (kind === 'delete') d.hideNow(ids); else mark(ids, 'Retiring…'); setSel((s) => s.filter((x) => !ids.includes(x))); }}
      onDone={(ids) => mark(ids, null)} />);
  // onboardings saved but not applied yet: shown on top at once, the sync registers them in the background
  const registered = new Set(d.datasets.map((x) => x.dataset_id).concat(d.deleting));
  const adding = [...new Map(d.pending.filter((p) => p.kind === 'save' && !registered.has(p.dataset_id)).map((p) => [p.dataset_id, p])).values()]
    .filter((p) => d.pending.filter((x) => x.dataset_id === p.dataset_id).pop()?.kind === 'save');
  return (
    <>
      {(d.deleting.length > 0 || adding.length > 0) && <div className="banner" role="status">
        {d.deleting.length > 0 && <>Deleted {d.deleting.length} dataset{d.deleting.length === 1 ? '' : 's'} ({d.deleting.join(', ')}). {d.deleting.length === 1 ? 'It is' : 'They are'} already gone from the app; {d.deleting.length === 1 ? 'its' : 'their'} history leaves the DQ tables {d.sync.jobRunning ? 'when the check run in progress finishes' : 'at the next check run'}. </>}
        {adding.length > 0 && <>Adding {adding.length} dataset{adding.length === 1 ? '' : 's'} in the background.</>}
        <span className="muted">You can keep working.</span>
      </div>}
      <div className="toolbar" style={{ marginTop: 0 }}><span style={{ flex: 1 }} /><SyncStatus only="datasets" /></div>
      {chosen.length > 0 && <div className="card selbar" role="region" aria-label="Selected datasets">
        <b>{chosen.length} selected</b>
        <button className="btn sm pri" disabled={checking || !chosen.some((x) => x.is_active)} onClick={() => void runSelected(chosen)}
          title="Runs the quality checks of the selected active datasets together in one run (one Spark session), then refreshes the scores.">
          ▶ Run checks on selected{chosen.some((x) => !x.is_active) ? ` (${chosen.filter((x) => x.is_active).length} active)` : ''}</button>
        <label className="muted" style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>Load date
          <input type="date" value={runDate} onChange={(e) => setRunDate(e.target.value)} title="Optional: check only this load date of tables that have a load date column" /></label>
        <button className="btn sm" disabled={!chosen.some((x) => x.is_active)} onClick={() => open('retire', chosen.filter((x) => x.is_active))}>Retire selected</button>
        <button className="btn sm danger" onClick={() => open('delete', chosen)}>Delete selected</button>
        <button className="link" onClick={() => setSel([])}>Clear selection</button>
        <span className="muted" style={{ fontSize: 12 }}>Whatever you pick runs for all selected datasets together, as one run.</span>
      </div>}
      <div className="card tablewrap" style={{ padding: 0 }}>
        <table className="dstable"><thead><tr>
          <th style={{ width: 34 }}><input type="checkbox" aria-label="Select all datasets" checked={allOn} onChange={(e) => setSel(e.target.checked ? visible.map((x) => x.dataset_id) : [])} /></th>
          <th>Dataset</th><th>Location</th><th>Stage</th><th>Primary key</th><th>Rules</th><th>SLA</th><th>DQ score</th><th>Status</th><th>Last run</th><th>Onboarded</th><th /></tr></thead>
          <tbody>
            {adding.map((p) => <tr key={`add-${p.dataset_id}`} style={{ opacity: 0.7 }}>
              <td /><td><b>{p.dataset_id}</b> <Badge cls="Info">Adding…</Badge></td>
              <td colSpan={8} className="muted" style={{ fontSize: 12 }}>Saved; the sync registers it and its rules in the background.</td>
              <td className="muted nowrap">{onboardedText(p.at)}</td><td /></tr>)}
            {d.datasets.map((x) => { const e = d.evalDs(x.dataset_id); const q = queued[x.dataset_id]; return (
              <tr key={x.dataset_id} className={sel.includes(x.dataset_id) ? 'sel' : undefined} style={x.is_active && !q ? undefined : { opacity: 0.6 }}>
                <td><input type="checkbox" aria-label={`Select ${x.dataset_id}`} disabled={!!q} checked={sel.includes(x.dataset_id)} onChange={(ev) => toggle(x.dataset_id, ev.target.checked)} /></td>
                <td><b className="dsid">{x.dataset_id}</b>{q ? <> <Badge cls="Warning">{q}</Badge></> : !x.is_active && <> <Badge cls="neutral">Retired</Badge></>}
                  {x.pending_sync && !q && <div className="sync-note" title="Saved and active in the app; the DQ tables get it at the next check run">waiting for sync</div>}
                  {x.owner_email && <div className="muted cell2" title="Data owner (alerts)">{x.owner_email}</div>}</td>
                <td className="nowrap">{x.lakehouse}<div className="muted cell2">{d.workspaceName(x.workspace_id)}</div></td>
                <td>{stageLabel(x.layer)}</td><td className="mono">{x.primary_key || <span className="muted">—</span>}</td>
                <td>{d.rules.filter((r) => r.dataset_id === x.dataset_id && r.is_active).length}</td><td className="nowrap">{x.sla_hours} h</td>
                <td><b style={{ color: scoreColor(e.score) }}>{fmt(e.score, 2)}</b></td><td className="nowrap"><StatusBadge s={e.status} /></td>
                <td className="muted nowrap" title={d.lastRunAt(x.dataset_id)?.toLocaleString('en-GB') ?? ''}>{ago(d.lastRunAt(x.dataset_id) ?? e.latest?.run_date)}</td>
                <td className="muted nowrap" title={x.onboarded_at ? `${x.onboarded_at} UTC` : 'not recorded'}>
                  {onboardedText(x.onboarded_at).split(', ')[0]}<div className="cell2">{onboardedText(x.onboarded_at).split(', ')[1] ?? ''}</div></td>
                <td className="nowrap">{q ? <span className="muted" style={{ fontSize: 12 }}>waiting for the sync…</span> : <>
                  <button className="btn sm" onClick={() => d.openDrawer(<DatasetWizard key={`edit-${x.dataset_id}-${Date.now()}`} edit={x} />)}>Edit</button>{' '}
                  <button className="btn sm" onClick={() => onOpenResults(x.dataset_id)}>Results</button>{' '}
                  {x.is_active
                    ? <button className="btn sm" onClick={() => open('retire', [x])}>Retire</button>
                    : <button className="btn sm" onClick={() => void activate(x)}>Activate</button>}{' '}
                  <button className="btn sm danger" onClick={() => open('delete', [x])}>Delete</button></>}
                </td>
              </tr>); })}
          </tbody></table>
      </div>
      <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>
        Datasets are stored in <span className="mono">dq_dataset</span>. Rules are picked per column from the standard rule library of the dataset&apos;s stage
        (<span className="mono">dq_standard_rule</span>; stage None and Reference use the Bronze library). Retire stops the checks and keeps the history; Delete removes the dataset with its rules and history.
      </p>
    </>
  );
}

// ------------------------------------------------------------------ retire / delete (one or many datasets, one sync)
function BulkDrawer({ kind, list, onQueued, onDone }: { kind: 'retire' | 'delete'; list: Dataset[]; onQueued: (ids: string[]) => void; onDone: (ids: string[]) => void }) {
  const d = useDq();
  const [ok, setOk] = useState(kind === 'retire');
  const [busy, setBusy] = useState('');
  const del = kind === 'delete';
  const ids = list.map((x) => x.dataset_id);
  const rulesOf = (id: string) => d.rules.filter((r) => r.dataset_id === id).length;
  const daysOf = (id: string) => d.scores.filter((s) => s.dataset_id === id).length;
  const one = list.length === 1;
  const go = async () => {
    const done: string[] = [];
    try {
      // every request is saved first (seconds), then ONE sync applies them all
      for (const [i, x] of list.entries()) {
        setBusy(`Saving ${i + 1} of ${list.length}…`);
        if (del) await requestDatasetDelete(x); else await saveDatasetEdit({ ...x, is_active: false }, 'Dataset retired');
        done.push(x.dataset_id);
      }
    } catch (e) {
      d.toast(`Could not save the ${del ? 'delete' : 'retire'} request${done.length ? ` (${done.length} of ${list.length} saved)` : ''}: ${(e as Error).message}`, 10000);
      if (!done.length) { setBusy(''); return; }
    }
    onQueued(done);
    d.closeDrawer();
    try {
      await applyEditsNow(d.toast, d.reload);
      d.toast(`${done.length === 1 ? done[0] : `${done.length} datasets`} ${del ? 'deleted' : 'retired'}.`);
    } finally { onDone(done); }
  };
  return (
    <>
      <header><h2>{del ? 'Delete' : 'Retire'} {one ? list[0].dataset_id : `${list.length} datasets`}</h2><button className="x" onClick={d.closeDrawer}>×</button></header>
      <div className="body">
        {del
          ? <p>This permanently removes {one ? 'the dataset' : 'these datasets'} from monitoring, with {one ? 'its' : 'their'} rules and the whole history (runs, results, quarantine records, profile):</p>
          : <p>{one ? 'The dataset stops' : 'These datasets stop'} being checked: the scheduled pipeline and &ldquo;Run all checks&rdquo; skip {one ? 'it' : 'them'}. Rules and all history are kept, and {one ? 'it' : 'each'} can be activated again at any time.</p>}
        <table style={{ marginBottom: 12 }}><thead><tr><th>Dataset</th><th>Rules</th><th>Days of scores</th></tr></thead>
          <tbody>{list.map((x) => <tr key={x.dataset_id}><td className="mono">{x.dataset_id}</td><td>{rulesOf(x.dataset_id)}</td><td>{daysOf(x.dataset_id)}</td></tr>)}</tbody></table>
        {del && <p className="muted" style={{ fontSize: 12 }}>The tables in the lakehouses are not touched. To stop checking but keep the history, use Retire instead.</p>}
        <p className="muted" style={{ fontSize: 12 }}>All {list.length > 1 ? `${list.length} requests are` : 'of it is'} applied by one sync run (about a minute).</p>
        {del && <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 12 }}>
          <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} /> I understand this cannot be undone
        </label>}
        {busy && <div className="banner" role="status" style={{ marginTop: 12 }}>{busy}</div>}
      </div>
      <footer><button className="btn" onClick={d.closeDrawer} disabled={!!busy}>Cancel</button>
        <button className={`btn pri${del ? ' danger-fill' : ''}`} disabled={!ok || !!busy || !ids.length} onClick={() => void go()}>
          {busy ? 'Working…' : del ? `Delete ${one ? 'permanently' : `${list.length} datasets permanently`}` : `Retire ${one ? 'dataset' : `${list.length} datasets`}`}</button></footer>
    </>
  );
}

// ------------------------------------------------------------------ onboard / edit wizard
function DatasetWizard({ edit }: { edit?: Dataset }) {
  const d = useDq();
  const isEdit = !!edit;
  const [step, setStep] = useState(1);
  // step 1 - where (create only) and what
  const wsList = d.workspaces.length ? d.workspaces : [{ id: HOME_WORKSPACE_ID, name: 'DQ-Dev' }];
  const [wsId, setWsId] = useState(edit?.workspace_id || HOME_WORKSPACE_ID);
  const [lakesByWs, setLakesByWs] = useState<Record<string, { id: string; name: string }[]>>({});
  const [lake, setLake] = useState(edit?.lakehouse ?? '');
  const [tablesByLake, setTablesByLake] = useState<Record<string, { schema: string; table: string }[]>>({});
  const [tableKey, setTableKey] = useState(edit ? `${edit.schema_name}|${edit.table_name}` : '');
  const [layer, setLayer] = useState<string | null>(edit ? edit.layer : null);   // null = not chosen yet ('' = None)
  const [sla, setSla] = useState(edit?.sla_hours || 24);
  const [owner, setOwner] = useState(edit?.owner_email ?? '');
  // contacts (alert e-mails) and lineage, kept in the config database through the server functions
  const [eng1, setEng1] = useState('');
  const [eng2, setEng2] = useState('');
  const [prevStage, setPrevStage] = useState('');
  const [savedSetting, setSavedSetting] = useState<DatasetSetting | null>(null);
  const [people, setPeople] = useState<Record<string, AccessMember[]>>({});
  // step 2 - profile and keys
  const [prof, setProf] = useState<ColInfo[]>([]);
  const [profLoaded, setProfLoaded] = useState(false);
  const [pk, setPk] = useState<string[]>(split(edit?.primary_key ?? ''));
  const [pii, setPii] = useState<string[]>(split(edit?.pii_columns ?? ''));
  const [loadDate, setLoadDate] = useState(edit?.load_date_column ?? '');
  const [active, setActive] = useState(edit ? edit.is_active : true);
  // step 3 - columns and rules
  const [lib, setLib] = useState<StdRule[]>([]);
  const [picks, setPicks] = useState<Assignment[]>([]);
  const [cards, setCards] = useState<string[]>([]);
  const [picksReady, setPicksReady] = useState(false);
  // status
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [working, setWorking] = useState(false);

  // ---- data for the pickers
  useEffect(() => {
    if (isEdit || lakesByWs[wsId]) return;
    let live = true;
    listLakehouses(wsId).then((l) => { if (live) setLakesByWs((m) => ({ ...m, [wsId]: l })); }).catch((e) => { if (live) setErr(`Could not list lakehouses: ${e.message}`); });
    return () => { live = false; };
  }, [wsId]); // eslint-disable-line react-hooks/exhaustive-deps
  const lakes = (lakesByWs[wsId] ?? []).filter((x) => !(wsId === HOME_WORKSPACE_ID && x.name === LAKEHOUSE_NAME)); // lh_dq holds the framework, never business data
  const lakeId = isEdit ? edit.lakehouse_id : lakes.find((x) => x.name === lake)?.id ?? '';
  const tables = tablesByLake[lakeId] ?? [];
  useEffect(() => {
    if (isEdit || !lakeId || tablesByLake[lakeId]) return;
    let live = true;
    listLakehouseTables(wsId, lakeId).then((t) => { if (live) setTablesByLake((m) => ({ ...m, [lakeId]: t })); }).catch((e) => { if (live) setErr(`Could not list tables: ${e.message}`); });
    return () => { live = false; };
  }, [lakeId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (people[wsId]) return;
    let live = true;
    listAccessMembers(wsId).then((r) => { if (live) setPeople((m) => ({ ...m, [wsId]: r.members })); }).catch(() => { if (live) setPeople((m) => ({ ...m, [wsId]: [] })); });
    return () => { live = false; };
  }, [wsId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!edit) return;
    let live = true;
    listDatasetSettings().then((l) => {
      if (!live) return;
      const s = l.find((x) => x.datasetId === edit.dataset_id) ?? null;
      setSavedSetting(s);
      if (s) { setEng1(s.dataEngineer1); setEng2(s.dataEngineer2); setPrevStage(s.previousStage); if (s.dataOwner) setOwner(s.dataOwner); }
    }).catch(() => { /* settings unavailable: the fields start empty */ });
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let live = true;
    loadStandardRules().then((l) => { if (live) setLib(l); }).catch((e) => { if (live) setErr(`Could not load the standard rule library (dq_standard_rule): ${e.message}`); });
    if (edit) loadProfile(edit.dataset_id).then((p) => { if (live) { setProf(p); setProfLoaded(true); } }).catch((e) => { if (live) { setErr(`Could not load the profile: ${e.message}`); setProfLoaded(true); } });
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const monitored = new Set(d.datasets.map((x) => `${x.workspace_id || HOME_WORKSPACE_ID}|${x.lakehouse}|${x.schema_name}|${x.table_name}`));
  const choices = tables.filter((t) => !t.table.startsWith('dq_') && !t.schema.startsWith('backup_'));
  const [schema, table] = tableKey ? tableKey.split('|') : ['', ''];
  // dataset name = "<lakehouse>.<table>"; the schema is only added when it is not the default "dbo"
  const datasetId = isEdit ? edit.dataset_id : schema && schema !== 'dbo' ? `${lake}.${schema}.${table}` : `${lake}.${table}`;
  const taken = !isEdit && d.datasets.some((x) => x.dataset_id === datasetId);

  const savedRules = useMemo(() => d.rules.filter((r) => r.dataset_id === datasetId), [d.rules, datasetId]);
  const otherRules = savedRules.filter((r) => r.is_active && !isCustomRule(r) && !lib.some((s) => s.std_rule_id === stdOf(r)));
  const stageLib = libraryFor(lib, layer ?? '');
  const ctx = { loadDate, cols: prof };

  const dsRow = (isActive: boolean): Dataset => ({
    dataset_id: datasetId, lakehouse: lake, schema_name: schema || 'dbo', table_name: table, layer: layer ?? '', domain: edit?.domain ?? '',
    primary_key: pk.join(','), owner_email: owner.trim(), sla_hours: sla, load_date_column: loadDate, pii_columns: pii.join(','), is_active: isActive,
    workspace_id: wsId, lakehouse_id: lakeId,
  });

  // a profile of this table from an earlier attempt can be reused instead of profiling again (create mode)
  const [earlierBy, setEarlierBy] = useState<Record<string, ColInfo[]>>({});
  const lookFor = !isEdit && table && !taken ? datasetId : '';
  const earlier = lookFor ? earlierBy[lookFor] ?? null : null;      // null = still looking (or nothing to look for)
  useEffect(() => {
    if (!lookFor || earlierBy[lookFor]) return;
    let live = true;
    loadProfile(lookFor).then((p) => { if (live) setEarlierBy((m) => ({ ...m, [lookFor]: p })); })
      .catch(() => { if (live) setEarlierBy((m) => ({ ...m, [lookFor]: [] })); });
    return () => { live = false; };
  }, [lookFor]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Profile the table where it lives; nothing is registered until the final Save, so an onboarding that is not finished
   * leaves no dataset behind. First on the lakehouse's SQL analytics endpoint (a few seconds, no Spark); if the endpoint
   * cannot (e.g. it does not list a brand-new table yet), with nb_dq_profile as before.
   */
  const profileNow = async () => {
    setWorking(true); setErr('');
    try {
      const before = (prof.length ? prof : earlier ?? [])[0]?.profiled_at ?? '';
      const loc = isEdit ? edit : { workspace_id: wsId, lakehouse_id: lakeId, schema_name: schema || 'dbo', table_name: table };
      setMsg(`Profiling ${table} on the SQL endpoint…`);
      const quick = await profileTable({ workspaceId: loc.workspace_id || HOME_WORKSPACE_ID, lakehouseId: loc.lakehouse_id || '', lakehouseName: isEdit ? edit.lakehouse : lake,
        schemaName: loc.schema_name || 'dbo', tableName: loc.table_name, datasetId }).catch((e: Error) => ({ ok: false, message: e.message, columns: [] as ColInfo[] }));
      if (quick.ok && quick.columns.length) {
        setProf(quick.columns); setProfLoaded(true); setStep(2); setMsg(''); setWorking(false);
        return;
      }
      console.info(`SQL endpoint profile not available (${quick.message}); using nb_dq_profile`);
      setMsg(`Profiling ${table} (nb_dq_profile)…`);
      const params: Record<string, string> = { dataset_id: datasetId };
      if (loc.workspace_id && loc.lakehouse_id) Object.assign(params, { workspace_id: loc.workspace_id, lakehouse_id: loc.lakehouse_id, schema_name: loc.schema_name || 'dbo', table_name: loc.table_name });
      const j = await runWithRetry('nb_dq_profile', params, (s) => setMsg(`Profiling ${table} (nb_dq_profile): ${s}`));
      if (j.status !== 'Completed') throw new Error(`Profiling ${j.status}${j.failureMessage ? `: ${j.failureMessage}` : ''}. Press Profile table to try again.`);
      setMsg('Reading the profile …');
      let p: ColInfo[] = [];
      for (let i = 0; i < 6; i++) {
        if (i) await new Promise((r) => setTimeout(r, 5000));
        p = await loadProfile(datasetId);
        if (p.length && p[0].profiled_at !== before) break;
      }
      if (!p.length || p[0].profiled_at === before) throw new Error('The profile finished but DQ Model does not show it yet. Wait a minute and press Profile table again.');
      setProf(p); setProfLoaded(true); setStep(2); setMsg('');
    } catch (e) { setErr((e as Error).message); setMsg(''); }
    setWorking(false);
  };

  // ---- step 3 setup: saved picks (edit) or a sensible start (create): PK not null + unique, table not empty
  const enterRules = () => {
    if (!picksReady) {
      let start: Assignment[];
      if (isEdit) start = assignmentsFromRules(savedRules, lib);
      else {
        start = [];
        const pickStd = (check: string, scope: 'column' | 'table') => stageLib.find((r) => r.check_type === check && r.scope === scope);
        for (const c of pk) for (const ck of ['not_null', 'unique']) { const s = pickStd(ck, 'column'); if (s) start.push({ std_rule_id: s.std_rule_id, column: c, values: {}, severity: s.severity }); }
        const ne = pickStd('row_count_min', 'table'); if (ne) start.push({ std_rule_id: ne.std_rule_id, column: '', values: defaultValues(ne, undefined), severity: ne.severity });
      }
      setPicks(start);
      const order = prof.map((c) => c.column_name);
      setCards([...new Set(start.map((a) => a.column).filter(Boolean))].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
      setPicksReady(true);
    }
    setStep(3);
  };

  const problems = picks.map((a) => pickParams(a, lib, ctx).missing);
  const ready = !problems.some((p) => p.length);
  const step2ok = profLoaded && prof.length > 0 && pk.length > 0;

  const save = async () => {
    setWorking(true); setErr('');
    try {
      const row = dsRow(active);
      const dsChanged = !isEdit || (['layer', 'primary_key', 'owner_email', 'sla_hours', 'load_date_column', 'pii_columns', 'is_active'] as const)
        .some((k) => String(row[k] ?? '') !== String(edit[k] ?? ''));
      const edits = planRuleEdits(datasetId, savedRules, picks, lib, ctx, ruleIdMaker(table, d.rules.map((r) => r.rule_id)));
      const contacts = { datasetId, previousStage: prevStage, dataOwner: owner.trim(), dataEngineer1: eng1.trim(), dataEngineer2: eng2.trim() };
      const contactsChanged = !savedSetting ? !!(contacts.previousStage || contacts.dataOwner || contacts.dataEngineer1 || contacts.dataEngineer2)
        : contacts.previousStage !== savedSetting.previousStage || contacts.dataOwner !== savedSetting.dataOwner
          || contacts.dataEngineer1 !== savedSetting.dataEngineer1 || contacts.dataEngineer2 !== savedSetting.dataEngineer2;
      if (!dsChanged && !edits.length && !contactsChanged) { d.toast('Nothing changed.'); d.closeDrawer(); return; }
      setMsg('Saving …');
      if (contactsChanged) await saveDatasetSettings(contacts);   // instant: no sync needed
      if (!dsChanged && !edits.length) { d.toast('Contacts and previous stage saved.'); d.closeDrawer(); return; }
      // saved and validated at once by Functions (no notebook); the DQ tables follow at the next check run
      const note = dsChanged ? await saveDatasetEdit(row, isEdit ? 'Dataset edited' : 'Dataset onboarded') : '';
      for (const [i, r] of edits.entries()) { setMsg(`Saving rules ${i + 1} of ${edits.length} …`); await saveRuleEdit(r); }
      d.hideNow([datasetId], false);            // onboarding again after a delete in this session: show it
      d.closeDrawer();
      await applyEditsNow(d.toast, d.reload);
      d.toast(`${datasetId} ${isEdit ? 'saved' : 'onboarded'}${edits.length ? ` with ${edits.length} rule change${edits.length === 1 ? '' : 's'}` : ''}.${note ? ` ${note}` : ''}`, note ? 10000 : 5000);
    } catch (e) { setErr((e as Error).message); setMsg(''); setWorking(false); }
  };

  const steps = ['Dataset', 'Profile', 'Columns and rules'];
  const toggle = (list: string[], set: (v: string[]) => void, c: string, on: boolean) => set(on ? [...list, c] : list.filter((x) => x !== c));
  const suggestedPk = prof.find((c) => c.row_count > 0 && c.distinct_count >= c.row_count && c.null_pct === 0)?.column_name;
  const dateCols = prof.filter((c) => ['date', 'timestamp'].includes(typeClass(c.data_type)));

  return (
    <>
      <div className="drawer-wide" hidden />
      <header><h2>{isEdit ? `Edit ${datasetId}` : 'Onboard dataset'}</h2><button className="x" onClick={d.closeDrawer}>×</button></header>
      <div className="body">
        <div className="steps">{steps.map((s, i) => <div key={s} className={i + 1 === step ? 'on' : i + 1 < step ? 'done' : ''}>{i + 1}. {s}</div>)}</div>

        {step === 1 && <>
          {isEdit ? <div className="facts" style={{ marginBottom: 14 }}>
            <span>Workspace</span><b>{d.workspaceName(edit.workspace_id)}</b><span>Lakehouse</span><b>{edit.lakehouse}</b><span>Table</span><b className="mono">{edit.schema_name === 'dbo' ? edit.table_name : `${edit.schema_name}.${edit.table_name}`}</b>
          </div> : <>
            <div className="field"><label>Workspace</label>
              <select value={wsId} onChange={(e) => { setWsId(e.target.value); setLake(''); setTableKey(''); }} disabled={working}>{wsList.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div>
            <div className="field"><label>Lakehouse</label>
              <select value={lake} onChange={(e) => { setLake(e.target.value); setTableKey(''); }} disabled={working}>
                <option value="">Choose a lakehouse…</option>
                {lakes.map((l) => <option key={l.id}>{l.name}</option>)}
              </select>{!lakesByWs[wsId] && !err && <div className="hint">Loading lakehouses…</div>}</div>
            <div className="field"><label>Table</label>
              <select value={tableKey} onChange={(e) => setTableKey(e.target.value)} disabled={working || !lake}>
                <option value="">Choose a table…</option>
                {choices.map((t) => { const m = monitored.has(`${wsId}|${lake}|${t.schema}|${t.table}`); return <option key={`${t.schema}|${t.table}`} value={`${t.schema}|${t.table}`} disabled={m}>{t.schema === 'dbo' ? t.table : `${t.schema}.${t.table}`}{m ? ' (already registered)' : ''}</option>; })}
              </select>{lake && !tablesByLake[lakeId] && !err && <div className="hint">Loading tables…</div>}</div>
          </>}
          <div className="row2">
            <div className="field"><label>Data stage *</label>
              <select value={layer === null ? '__unset' : layer || 'None'} onChange={(e) => setLayer(e.target.value === 'None' ? '' : e.target.value)} disabled={working}>
                {layer === null && <option value="__unset">Choose a stage…</option>}
                {STAGES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <div className="hint">{layer === null ? 'Decides which standard rules you can pick.' : `Rules from the ${libraryStage(layer)} library${libraryStage(layer) !== (layer || 'None') ? ` (${stageLabel(layer)} uses Bronze)` : ''}.`}</div></div>
            <div className="field"><label>Previous stage</label>
              <select value={prevStage} onChange={(e) => setPrevStage(e.target.value)} disabled={working}>
                <option value="">None (first stage / source system)</option>
                {d.datasets.filter((x) => x.dataset_id !== datasetId).sort((a, b) => a.dataset_id.localeCompare(b.dataset_id))
                  .map((x) => <option key={x.dataset_id} value={x.dataset_id}>{x.dataset_id}{x.layer ? ` · ${stageLabel(x.layer)}` : ''}</option>)}
              </select>
              <div className="hint">The dataset this one is built from. Failed records are compared with it to suggest whether the problem is in the source or in the transformation.</div></div>
          </div>
          <div className="row2">
            <div className="field"><label>Freshness SLA (hours)</label><input type="number" min={1} value={sla} onChange={(e) => setSla(Number(e.target.value))} disabled={working} /></div>
            <PersonPick label="Data owner" value={owner} onChange={setOwner} people={people[wsId]} disabled={working} />
          </div>
          <div className="row2">
            <PersonPick label="Data engineer 1" value={eng1} onChange={setEng1} people={people[wsId]} disabled={working} />
            <PersonPick label="Data engineer 2" value={eng2} onChange={setEng2} people={people[wsId]} disabled={working} />
          </div>
          <div className="hint" style={{ marginTop: -4, marginBottom: 8 }}>The data owner and data engineers are the people responsible for this dataset; it appears under Governance → Data quality you own for them.</div>
          {!isEdit && table && <div className="hint">Dataset name: <span className="mono">{datasetId}</span>{taken && ' — already registered (use Edit in the list)'}</div>}
          {!isEdit && !!earlier?.length && <div className="banner" style={{ marginTop: 8 }}>
            This table was profiled {profiledAgo(earlier[0].profiled_at)} ({earlier[0].row_count.toLocaleString()} rows, {earlier.length} columns). Use that profile, or profile again for fresh numbers.</div>}
          {isEdit && layer !== edit.layer && <div className="banner" style={{ marginTop: 8 }}>Stage changed: the rule picker will offer the {libraryStage(layer ?? '')} library. Rules already on the dataset stay until you remove them.</div>}
        </>}

        {step === 2 && <>
          {!prof.length ? <div className="card empty">
            {profLoaded ? <>This dataset has no profile yet. <button className="btn sm" disabled={working} onClick={() => void profileNow()}>{working ? 'Profiling…' : 'Profile now'}</button></> : 'Loading the profile…'}
          </div> : <>
            <div className="sub" style={{ marginBottom: 10 }}>{prof[0].row_count.toLocaleString()} rows, profiled {profiledAgo(prof[0].profiled_at)}
              {isEdit && <> · <button className="link" disabled={working} onClick={() => void profileNow()}>{working ? 'profiling…' : 'profile again'}</button></>}.
              Tick the primary key (required) and any columns holding personal data (PII is hashed in quarantine).</div>
            <table><thead><tr><th>Column</th><th>Type</th><th>Null %</th><th>Distinct</th><th style={{ textAlign: 'center' }}>Primary key</th><th style={{ textAlign: 'center' }}>PII</th></tr></thead>
              <tbody>{prof.map((c) => <tr key={c.column_name}>
                <td className="mono">{c.column_name}{c.column_name === suggestedPk && !pk.length && <> <Badge cls="Info">all distinct</Badge></>}</td>
                <td className="muted">{c.data_type}</td>
                <td style={{ color: c.null_pct > 0 ? 'var(--warn)' : 'inherit' }}>{fmt(c.null_pct, 2)}%</td><td>{c.distinct_count.toLocaleString()}</td>
                <td style={{ textAlign: 'center' }}><input type="checkbox" aria-label={`${c.column_name} is the primary key`} checked={pk.includes(c.column_name)} onChange={(e) => toggle(pk, setPk, c.column_name, e.target.checked)} /></td>
                <td style={{ textAlign: 'center' }}><input type="checkbox" aria-label={`${c.column_name} holds PII`} checked={pii.includes(c.column_name)} onChange={(e) => toggle(pii, setPii, c.column_name, e.target.checked)} /></td>
              </tr>)}</tbody></table>
            {!pk.length && <div role="alert" style={{ color: 'var(--bad)', fontSize: 12, marginTop: 8 }}>Choose the primary key column{suggestedPk ? <> — <button className="link" onClick={() => setPk([suggestedPk])}>use {suggestedPk}</button> (all values distinct, no nulls)</> : ''}.</div>}
            <div className="row2" style={{ marginTop: 14 }}>
              <div className="field"><label>Load date column</label>
                <select value={loadDate} onChange={(e) => setLoadDate(e.target.value)}><option value="">None (checks the whole table)</option>{dateCols.map((c) => <option key={c.column_name}>{c.column_name}</option>)}</select>
                <div className="hint">The daily pipeline checks one load date at a time with this column.</div></div>
              <div className="field"><label>Status</label>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 400, fontSize: 14 }}><input type="checkbox" style={{ width: 'auto' }} checked={active} onChange={(e) => setActive(e.target.checked)} /> Active (included in scheduled checks)</label></div>
            </div>
          </>}
        </>}

        {step === 3 && <RulesStep {...{ prof, pk, pii, picks, setPicks, cards, setCards, stageLib, lib, layer: layer ?? '', ctx, problems, otherRules, datasetId, slaHours: sla }} />}

        {msg && <div className="banner" role="status" style={{ marginTop: 12 }}>{msg}</div>}
        {err && <div role="alert" style={{ color: 'var(--bad)', fontSize: 12, marginTop: 10, wordBreak: 'break-word' }}>{err}</div>}
        {!isEdit && step > 1 && <div className="hint" style={{ marginTop: 12 }}>Nothing is registered until you press &ldquo;Add dataset&rdquo;; cancelling leaves no dataset behind.</div>}
      </div>
      <footer>
        {step === 1 && <><button className="btn" onClick={d.closeDrawer}>Cancel</button>
          {isEdit
            ? <button className="btn pri" disabled={layer === null || !lib.length} onClick={() => setStep(2)}>Next</button>
            : earlier?.length
              ? <><button className="btn" disabled={!table || taken || layer === null || working || !lib.length} onClick={() => void profileNow()}>{working ? 'Profiling…' : 'Profile again'}</button>
                <button className="btn pri" disabled={layer === null || working || !lib.length} onClick={() => { setProf(earlier); setProfLoaded(true); setStep(2); }}>Use this profile</button></>
              : <button className="btn pri" disabled={!table || taken || layer === null || working || !lib.length || earlier === null} onClick={() => void profileNow()}>{working ? 'Profiling…' : 'Profile table'}</button>}</>}
        {step === 2 && <><button className="btn" onClick={() => setStep(1)} disabled={working}>Back</button><button className="btn pri" disabled={!step2ok || working} onClick={enterRules}>Next: columns and rules</button></>}
        {step === 3 && <><button className="btn" onClick={() => setStep(2)} disabled={working}>Back</button>
          <button className="btn pri" disabled={!ready || working || (!isEdit && !picks.length)} onClick={() => void save()}>{working ? 'Saving…' : isEdit ? 'Save changes' : `Add dataset with ${picks.length} rule${picks.length === 1 ? '' : 's'}`}</button></>}
      </footer>
    </>
  );
}

type RulesStepProps = {
  prof: ColInfo[]; pk: string[]; pii: string[]; picks: Assignment[]; setPicks: (p: Assignment[]) => void; cards: string[]; setCards: (c: string[]) => void;
  stageLib: StdRule[]; lib: StdRule[]; layer: string; ctx: { loadDate: string; cols: ColInfo[] }; problems: string[][];
  otherRules: { rule_id: string; column_name: string; description: string; check_type: string }[]; datasetId: string; slaHours: number;
};
function RulesStep({ prof, pk, pii, picks, setPicks, cards, setCards, stageLib, lib, layer, ctx, problems, otherRules, datasetId, slaHours }: RulesStepProps) {
  const d = useDq();
  const colOf = (c: string) => prof.find((x) => x.column_name === c);
  const stdById = (id: string) => lib.find((r) => r.std_rule_id === id);
  const free = prof.filter((c) => !cards.includes(c.column_name));
  const add = (std: StdRule, column: string) => setPicks([...picks, { std_rule_id: std.std_rule_id, column, values: defaultValues(std, colOf(column)), severity: std.severity }]);
  const removeCard = (c: string) => { setPicks(picks.filter((a) => a.column !== c)); setCards(cards.filter((x) => x !== c)); };
  const update = (i: number, a: Partial<Assignment>) => setPicks(picks.map((x, j) => (j === i ? { ...x, ...a } : x)));
  const otherDatasets = d.datasets.filter((x) => x.dataset_id !== datasetId);

  const remove = (i: number) => setPicks(picks.filter((_, j) => j !== i));
  const missingLine = (i: number) => problems[i]?.length > 0 && <div role="alert" style={{ color: 'var(--bad)', fontSize: 12, marginTop: 4 }}>Missing: {problems[i].join(', ')}</div>;

  /** A rule the user writes: name, any engine check type, its parameters, threshold and severity. */
  const customRow = (a: Assignment, i: number) => {
    const c = a.custom!;
    const ck = CHECKS[c.check_type];
    const types = customChecks(a.column ? 'column' : 'table');
    const setC = (patch: Partial<CustomDef>) => update(i, { custom: { ...c, ...patch } });
    const changeType = (t: string) => {
      const def = CHECKS[t];
      const values: Record<string, string> = {};
      if (t === 'schema_drift') values.expected = JSON.stringify(Object.fromEntries(prof.map((x) => [x.column_name, x.data_type])));
      if (t === 'freshness') values.sla_hours = String(slaHours);
      update(i, { values, severity: def?.severity ?? a.severity, custom: { ...c, check_type: t, threshold: def ? String(def.threshold) : c.threshold } });
    };
    const built = buildCustomParams(a).params;
    return (
      <div key={`${a.std_rule_id}|${a.column}`} className="pick custom">
        <div className="pick-head">
          <div className="field" style={{ marginBottom: 0 }}><label>Custom rule name *</label>
            <input value={c.name} onChange={(e) => setC({ name: e.target.value })} placeholder={a.column ? `e.g. ${a.column} must be at most 80 characters` : 'e.g. At least 1,000 rows per load'} /></div>
          <select value={a.severity} onChange={(e) => update(i, { severity: e.target.value })} aria-label="Severity">{SEVERITIES.map((v) => <option key={v}>{v}</option>)}</select>
          <button className="x" title="Remove rule" aria-label="Remove custom rule" onClick={() => remove(i)}>×</button>
        </div>
        <div className="pick-inputs">
          <div className="field" style={{ marginBottom: 0 }}><label>Check type *</label>
            <select value={c.check_type} onChange={(e) => changeType(e.target.value)}>
              <option value="">Choose a check…</option>
              {types.map((t) => <option key={t} value={t}>{CHECKS[t].label} ({CHECKS[t].dim})</option>)}
            </select></div>
          {ck?.params.map((p) => {
            const v = a.values[p.k] ?? '';
            const set = (val: string) => update(i, { values: { ...a.values, [p.k]: val } });
            const label = <label>{p.l}{p.optional ? '' : ' *'}</label>;
            if (p.options) return <div key={p.k} className="field" style={{ marginBottom: 0 }}>{label}<select value={v} onChange={(e) => set(e.target.value)}><option value="">Choose…</option>{p.options.map((o) => <option key={o}>{o}</option>)}</select></div>;
            if (p.k.endsWith('_dataset')) return <div key={p.k} className="field" style={{ marginBottom: 0 }}>{label}<select value={v} onChange={(e) => set(e.target.value)}><option value="">Choose a dataset…</option>{otherDatasets.map((x) => <option key={x.dataset_id}>{x.dataset_id}</option>)}</select></div>;
            if (p.k === 'date_col' || p.k === 'metric_col') return <div key={p.k} className="field" style={{ marginBottom: 0 }}>{label}<select value={v} onChange={(e) => set(e.target.value)}><option value="">Choose a column…</option>{prof.map((x) => <option key={x.column_name}>{x.column_name}</option>)}</select></div>;
            if (p.json) return <div key={p.k} className="field" style={{ marginBottom: 0, gridColumn: '1 / -1' }}>{label}<textarea value={v} onChange={(e) => set(e.target.value)} placeholder={p.ph} /></div>;
            const isExpr = p.k === 'expr';
            return <div key={p.k} className="field" style={{ marginBottom: 0, ...(isExpr ? { gridColumn: '1 / -1' } : {}) }}>{label}
              <input value={v} type={p.num ? 'number' : 'text'} onChange={(e) => set(e.target.value)} placeholder={isExpr && a.column ? `e.g. length(\`{col}\`) <= 80` : p.ph ?? ''} />
              {isExpr && <div className="hint">Spark SQL that must be true for every row{a.column ? <>; <span className="mono">{'{col}'}</span> means {a.column}</> : ''}.</div>}</div>;
          })}
          {ck && <div className="field" style={{ marginBottom: 0 }}><label>Threshold % *</label>
            <input type="number" min={0} max={100} step={0.1} value={c.threshold} onChange={(e) => setC({ threshold: e.target.value })} />
            <div className="hint">{ck.table ? 'Table checks pass or fail as a whole.' : 'Share of rows that must pass.'}</div></div>}
        </div>
        {ck && <div className="muted mono" style={{ fontSize: 11, marginTop: 6, wordBreak: 'break-word' }}>Engine check: {ck.code(a.column || 'column', built)}</div>}
        {missingLine(i)}
      </div>
    );
  };

  const ruleRow = (a: Assignment, i: number) => {
    if (a.custom) return customRow(a, i);
    const s = stdById(a.std_rule_id);
    if (!s) return null;
    const { inputs } = parseInputs(s.inputs);
    const foreign = s.data_stage !== libraryStage(layer);
    return (
      <div key={`${a.std_rule_id}|${a.column}`} className="pick">
        <div className="pick-head">
          <div><b>{s.rule_name}</b> <span className="muted mono" style={{ fontSize: 11 }}>{s.std_rule_id}</span>{foreign && <> <Badge cls="Warning">{s.data_stage} library</Badge></>}
            <div className="muted" style={{ fontSize: 12 }}>{s.description}</div></div>
          <select value={a.severity} onChange={(e) => update(i, { severity: e.target.value })} aria-label="Severity">{SEVERITIES.map((v) => <option key={v}>{v}</option>)}</select>
          <button className="x" title="Remove rule" aria-label={`Remove ${s.rule_name}`} onClick={() => remove(i)}>×</button>
        </div>
        {inputs.length > 0 && <div className="pick-inputs">{inputs.map((inp) => {
          const v = a.values[inp.key] ?? '';
          const set = (val: string) => update(i, { values: { ...a.values, [inp.key]: val } });
          return <div key={inp.key} className="field" style={{ marginBottom: 0 }}><label>{inp.label}{inp.optional ? '' : ' *'}</label>
            {inp.type === 'dataset' ? <select value={v} onChange={(e) => set(e.target.value)}><option value="">Choose a dataset…</option>{otherDatasets.map((x) => <option key={x.dataset_id}>{x.dataset_id}</option>)}</select>
              : inp.type === 'column' ? <select value={v} onChange={(e) => set(e.target.value)}><option value="">Choose a column…</option>{prof.filter((c) => c.column_name !== a.column && ['date', 'timestamp'].includes(typeClass(c.data_type))).map((c) => <option key={c.column_name}>{c.column_name}</option>)}</select>
              : <input value={v} type={inp.type === 'number' ? 'number' : 'text'} onChange={(e) => set(e.target.value)} placeholder={inp.type === 'list' ? 'A, B, C' : ''} />}</div>;
        })}</div>}
        {missingLine(i)}
      </div>
    );
  };

  const addCustom = (column: string) => {
    // unique key for a not-yet-saved custom pick: one more than the highest "CUSTOM-new-<n>" on screen
    const n = 1 + Math.max(0, ...picks.map((p) => Number(p.std_rule_id.match(/^CUSTOM-new-(\d+)$/)?.[1] ?? 0)));
    setPicks([...picks, { std_rule_id: `${CUSTOM_PREFIX}new-${n}`, column, values: {}, severity: 'Warning', custom: { name: '', check_type: '', threshold: '' } }]);
  };
  const addRule = (column: string) => {
    const col = colOf(column);
    const opts = stageLib.filter((s) => (column ? fitsColumn(s, col) : s.scope === 'table') && !picks.some((a) => a.std_rule_id === s.std_rule_id && a.column === column));
    return (
      <select className="addrule" value="" aria-label={`Add a rule to ${column || 'the whole table'}`}
        onChange={(e) => { if (e.target.value === '__custom') addCustom(column); else { const s = stdById(e.target.value); if (s) add(s, column); } }}>
        <option value="">+ Add rule…</option>
        {opts.length > 0 && <optgroup label={`${libraryStage(layer)} standard rules`}>
          {opts.map((s) => { const why = unavailableReason(s, ctx); return <option key={s.std_rule_id} value={s.std_rule_id} disabled={!!why}>{s.rule_name} ({s.severity}){why ? ` — ${why}` : ''}</option>; })}
        </optgroup>}
        {!opts.length && <option value="" disabled>No more {libraryStage(layer)} rules fit this {column ? 'column type' : 'table'}</option>}
        <optgroup label="Your own rule"><option value="__custom">✎ Custom rule…</option></optgroup>
      </select>
    );
  };

  const card = (column: string) => {
    const col = colOf(column);
    const mine = picks.map((a, i) => [a, i] as const).filter(([a]) => a.column === column);
    return (
      <div key={column || '__table'} className="colcard">
        <div className="colcard-head">
          <div>{column ? <><b className="mono">{column}</b> <span className="muted" style={{ fontSize: 12 }}>{col?.data_type ?? 'not in the profile'}</span>
            {pk.includes(column) && <> <Badge cls="Info">PK</Badge></>}{pii.includes(column) && <> <Badge cls="Warning">PII</Badge></>}</>
            : <><b>Whole table</b> <span className="muted" style={{ fontSize: 12 }}>rules on the table, not one column</span></>}</div>
          {column && <button className="btn sm" onClick={() => removeCard(column)}>Remove column</button>}
        </div>
        {mine.map(([a, i]) => ruleRow(a, i))}
        {addRule(column)}
      </div>
    );
  };

  // rules the profile suggests: what each column's numbers say (keys, formats, allowed values, ranges, freshness, table size, schema)
  const have = new Set(picks.map((a) => `${a.column}|${a.custom ? a.custom.check_type : stdById(a.std_rule_id)?.check_type ?? ''}`));
  const suggestions = suggestRules(prof, { pk, slaHours, existing: have });
  const recommended = suggestions.filter((s) => s.recommended);
  const addSuggested = (list: Suggested[]) => {
    let n = 1 + Math.max(0, ...picks.map((p) => Number(p.std_rule_id.match(/^CUSTOM-new-(\d+)$/)?.[1] ?? 0)));
    const adds = list.map((s) => s.build(n++));
    setPicks([...picks, ...adds]);
    const order = prof.map((c) => c.column_name);
    const fresh = [...new Set(adds.map((a) => a.column).filter((c) => c && !cards.includes(c)))];
    if (fresh.length) setCards([...cards, ...fresh].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
  };

  return (
    <>
      {suggestions.length > 0 && (
        <details className="sugg-panel" open>
          <summary><b>Suggested rules</b> <span className="muted">· {suggestions.length} from what the profile shows{recommended.length ? `, ${recommended.length} recommended` : ''}</span></summary>
          <div className="sugg-actions">
            {recommended.length > 0 && <button className="btn sm pri" onClick={() => addSuggested(recommended)}>Add the {recommended.length} recommended</button>}
            <button className="btn sm" onClick={() => addSuggested(suggestions)}>Add all {suggestions.length}</button>
            <span className="muted" style={{ fontSize: 12 }}>You can change or remove any rule afterwards.</span>
          </div>
          <div className="sugg-list">
            {suggestions.map((s) => (
              <div key={s.key} className="sugg-row">
                <div><b>{s.title}</b> {s.recommended && <Badge cls="Info">recommended</Badge>} <Badge cls={s.build(0).severity}>{s.build(0).severity}</Badge>
                  <div className="muted" style={{ fontSize: 12 }}>{s.column ? <span className="mono">{s.column}</span> : 'whole table'} · {s.why}</div></div>
                <button className="btn sm" onClick={() => addSuggested([s])}>Add</button>
              </div>
            ))}
          </div>
        </details>
      )}
      <div className="sub" style={{ marginBottom: 10 }}>
        Add the columns to check, then pick rules for each from the <b>{libraryStage(layer)}</b> standard library{libraryStage(layer) !== (layer || 'None') ? ` (stage ${stageLabel(layer)} uses Bronze)` : ''}.
        A rule can be used on several columns; each column gets its own rule so its quality is tracked separately.
      </div>
      <div className="row" style={{ gap: 8, marginBottom: 12 }}>
        <select className="addrule" value="" onChange={(e) => e.target.value && setCards([...cards, e.target.value])} aria-label="Add a column" disabled={!free.length}>
          <option value="">+ Add column…</option>
          {free.map((c) => <option key={c.column_name} value={c.column_name}>{c.column_name} ({c.data_type})</option>)}
        </select>
        <span className="muted" style={{ fontSize: 12 }}>{cards.length} column{cards.length === 1 ? '' : 's'} · {picks.length} rule{picks.length === 1 ? '' : 's'}</span>
      </div>
      {cards.map(card)}
      {card('')}
      {otherRules.length > 0 && <div className="card" style={{ marginTop: 12, background: '#fafafa' }}>
        <b>Other rules on this dataset ({otherRules.length})</b>
        <div className="muted" style={{ fontSize: 12, margin: '4px 0 8px' }}>Made outside the standard library (custom or earlier rules). They stay as they are; change them on the Rules page.</div>
        <div style={{ fontSize: 12, lineHeight: 1.7 }}>{otherRules.map((r) => <div key={r.rule_id}><span className="mono">{r.rule_id}</span> · {r.description || r.check_type}{r.column_name ? <> · <span className="mono">{r.column_name}</span></> : ''}</div>)}</div>
      </div>}
    </>
  );
}