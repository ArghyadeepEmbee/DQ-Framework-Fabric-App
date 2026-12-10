import { useEffect, useMemo, useRef, useState } from 'react';
import { loadProfile, saveRuleEdit, type Rule } from './api';
import { MAX_TABLES, MULTI_CHECK, TEMPLATES, defaultAlias, guessKeys, multiParams, readMulti, validateMulti, type TableRef } from './customSql';
import { startRun, useRunState } from './runState';
import { autoSync } from './Rules';
import type { ColInfo } from './stdRules';
import { useDq } from './store';
import { Badge, ErrorCard, Loading } from './ui';
import { act } from './DqApp';

/** Custom checks: rules written as SQL over two or more datasets (check type multi_table_sql). */
export function CustomChecksView() {
  const d = useDq();
  const mine = useMemo(() => d.rules.filter((r) => r.check_type === MULTI_CHECK), [d.rules]);
  const openForm = (r?: Rule) => d.openDrawer(<CustomCheckForm initial={r} />);
  const run = useRunState();
  const [sel, setSel] = useState<string[]>([]);   // rule ids of the selected (active) checks
  const selectable = mine.filter((r) => r.is_active);
  const picked = selectable.filter((r) => sel.includes(r.rule_id));
  const hosts = [...new Set(picked.map((r) => r.dataset_id))];
  const allPicked = selectable.length > 0 && picked.length === selectable.length;
  const toggle = (id: string, on: boolean) => setSel((s) => (on ? [...s, id] : s.filter((x) => x !== id)));
  // a check runs with the other rules of the dataset it belongs to (one job, one score per dataset)
  const runPicked = () => {
    if (!hosts.length || run.busy) return;
    d.go('run');
    void startRun(hosts, `Custom checks: ${picked.map((r) => r.rule_id).join(', ')}`, '', d.reload);
    setSel([]);
  };

  useEffect(() => {
    const h = (ev: Event) => { if ((ev as CustomEvent).detail.name === 'newcustom') openForm(undefined); };
    window.addEventListener('dq-act', h);
    return () => window.removeEventListener('dq-act', h);
  });

  if (d.loading && !d.rules.length) return <Loading what="custom checks" />;
  if (d.error) return <ErrorCard error={d.error} onRetry={() => void d.reload()} />;

  return (
    <>
      <div className="card cc-intro">
        <h3>Write your own check across tables</h3>
        <p>Pick two or more datasets, look at their columns, and write one SQL <b>SELECT</b> that returns the rows that <b>fail</b>. Every run executes it, scores it like any other rule, and sends the failing rows to Quarantine.</p>
        <ul>
          <li><b>Orders without a customer:</b> <span className="mono">SELECT o.* FROM orders o LEFT JOIN customers c ON o.customer_id = c.customer_id WHERE c.customer_id IS NULL</span></li>
          <li><b>Gold does not match Silver:</b> <span className="mono">SELECT g.* FROM gold_sales g JOIN silver_sales s ON g.sale_id = s.sale_id WHERE g.net_amount &lt;&gt; s.net_amount</span></li>
        </ul>
        <button className="btn pri" onClick={() => openForm()}>{'+'} New custom check</button>
      </div>
      {mine.length > 0 && (
        <div className="toolbar cc-runbar">
          <span className="muted">{picked.length
            ? <>{picked.length} check{picked.length === 1 ? '' : 's'} selected · runs {hosts.length} dataset{hosts.length === 1 ? '' : 's'}: <b>{hosts.join(', ')}</b> (with their other rules)</>
            : 'Tick the checks to run, then press Run selected.'}</span>
          <span style={{ flex: 1 }} />
          {picked.length > 0 && <button className="btn sm" onClick={() => setSel([])}>Clear</button>}
          <button className="btn pri" disabled={!picked.length || run.busy} title={run.busy ? 'A check run is already going: see Run & schedule' : undefined} onClick={runPicked}>
            {run.busy ? 'A run is going…' : `Run selected${picked.length ? ` (${picked.length})` : ''}`}</button>
        </div>
      )}
      <div className="card cc-list">
        {!mine.length ? <div className="empty" style={{ padding: 22 }}>No custom checks yet. Press <b>New custom check</b> to write the first one.</div> : (
          <table><thead><tr><th style={{ width: 34 }}><input type="checkbox" aria-label="Select all active checks" checked={allPicked} disabled={!selectable.length}
              onChange={(e) => setSel(e.target.checked ? selectable.map((r) => r.rule_id) : [])} /></th>
            <th>Check</th><th>Belongs to</th><th>Tables</th><th>Threshold</th><th>Severity</th><th>Last result</th><th /></tr></thead>
            <tbody>{mine.map((r) => {
              const m = readMulti(r.params_json);
              const ev = d.latestResults.find((x) => x.rule_id === r.rule_id && x.dataset_id === r.dataset_id);
              return (
                <tr key={r.rule_id} style={r.is_active ? undefined : { opacity: 0.55 }}>
                  <td><input type="checkbox" aria-label={`Select ${r.rule_id}`} disabled={!r.is_active} title={r.is_active ? undefined : 'Retired checks do not run'}
                    checked={sel.includes(r.rule_id) && r.is_active} onChange={(e) => toggle(r.rule_id, e.target.checked)} /></td>
                  <td><b>{r.description || r.rule_id}</b><div className="muted mono" style={{ fontSize: 11 }}>{r.rule_id} · v{r.version}</div>
                    <div className="cc-sql" title={m.sql}>{m.sql}</div></td>
                  <td>{r.dataset_id}</td>
                  <td>{m.tables.map((t) => <div key={t.alias} className="cc-tab"><span className="mono">{t.alias}</span> <span className="muted">= {t.dataset_id}</span></div>)}</td>
                  <td>{r.threshold_pct}%</td><td><Badge cls={r.severity}>{r.severity}</Badge></td>
                  <td>{!r.is_active ? <Badge cls="neutral">Retired</Badge> : !ev ? <Badge cls="neutral">Not run</Badge>
                    : ev.status === 'Pass' ? <Badge cls="pass">Pass</Badge> : ev.status === 'Error' ? <Badge cls="fail">Error</Badge> : <Badge cls="fail">Fail</Badge>}
                    {ev && r.is_active && <div className="muted" style={{ fontSize: 11 }}>{ev.status === 'Error' ? ev.error_message.slice(0, 80) : `${ev.records_failed.toLocaleString()} of ${ev.records_checked.toLocaleString()} rows fail`}</div>}</td>
                  <td><button className="btn sm" onClick={() => openForm(r)}>Edit</button></td>
                </tr>
              );
            })}</tbody></table>
        )}
      </div>
      <span style={{ display: 'none' }}>{void act}</span>
    </>
  );
}

const newId = () => `NEW-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.toUpperCase();

export function CustomCheckForm({ initial, defaultHost }: { initial?: Rule; defaultHost?: string }) {
  const d = useDq();
  const isNew = !initial;
  const start = initial ? readMulti(initial.params_json) : { tables: [] as TableRef[], sql: '' };
  const [host, setHost] = useState(initial?.dataset_id ?? defaultHost ?? d.datasets.find((x) => x.is_active)?.dataset_id ?? '');
  const [tables, setTables] = useState<TableRef[]>(() => (start.tables.length ? start.tables
    : host ? [{ alias: defaultAlias(d.datasets.find((x) => x.dataset_id === host)?.table_name ?? host), dataset_id: host }] : []));
  const [sql, setSql] = useState(start.sql);
  const [name, setName] = useState(initial?.description ?? '');
  const [severity, setSeverity] = useState(initial?.severity ?? 'Warning');
  const [threshold, setThreshold] = useState(String(initial?.threshold_pct ?? 100));
  const [cols, setCols] = useState<Record<string, ColInfo[] | 'loading' | 'none'>>({});
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);

  // columns of each table come from its latest profile
  const wanted = [...new Set(tables.map((t) => t.dataset_id))];
  const missing = wanted.filter((id) => !(id in cols));
  const missingKey = missing.join('|');
  useEffect(() => {
    if (!missingKey) return;
    const ids = missingKey.split('|');
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCols((c) => ({ ...c, ...Object.fromEntries(ids.map((id) => [id, 'loading' as const])) }));
    for (const id of ids) loadProfile(id).then((p) => setCols((c) => ({ ...c, [id]: p.length ? p : 'none' }))).catch(() => setCols((c) => ({ ...c, [id]: 'none' })));
  }, [missingKey]);

  const colNames: Record<string, string[] | undefined> = Object.fromEntries(wanted.map((id) => { const c = cols[id]; return [id, Array.isArray(c) ? c.map((x) => x.column_name) : undefined]; }));
  const problems = validateMulti(tables, sql, host, colNames);
  const dsOf = (id: string) => d.datasets.find((x) => x.dataset_id === id);

  const setAlias = (i: number, alias: string) => setTables(tables.map((t, j) => (j === i ? { ...t, alias } : t)));
  const addTable = (id: string) => { if (id) setTables([...tables, { alias: defaultAlias(dsOf(id)?.table_name ?? id, tables.map((t) => t.alias)), dataset_id: id }]); };
  const removeTable = (i: number) => setTables(tables.filter((_, j) => j !== i));
  const changeHost = (id: string) => {
    const others = tables.filter((t) => t.dataset_id !== host && t.dataset_id !== id);
    const own = tables.find((t) => t.dataset_id === id) ?? { alias: defaultAlias(dsOf(id)?.table_name ?? id, others.map((t) => t.alias)), dataset_id: id };
    setHost(id); setTables([own, ...others]);
  };

  const insert = (text: string) => {
    const el = area.current;
    const a = el?.selectionStart ?? sql.length, b = el?.selectionEnd ?? sql.length;
    setSql(sql.slice(0, a) + text + sql.slice(b));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(a + text.length, a + text.length); });
  };
  const fillTemplate = (id: string) => {
    const t = TEMPLATES.find((x) => x.id === id);
    if (!t || tables.length < 2) return;
    const a = tables.find((x) => x.dataset_id === host) ?? tables[0], b = tables.find((x) => x !== a) ?? tables[1];
    const ca = cols[a.dataset_id], cb = cols[b.dataset_id];
    const [ka, kb] = guessKeys(Array.isArray(ca) ? ca : undefined, Array.isArray(cb) ? cb : undefined, dsOf(a.dataset_id)?.primary_key ?? '');
    setSql(t.build(a.alias, b.alias, ka, kb));
  };

  const thr = Number(threshold);
  const nameOk = name.trim().length > 0;
  const thrOk = threshold.trim() !== '' && thr >= 0 && thr <= 100;
  const canSave = !saving && nameOk && thrOk && !problems.errors.length;

  const save = async (runNow: boolean) => {
    setErr(''); setSaving(true);
    try {
      const id = await saveRuleEdit({
        rule_id: isNew ? newId() : initial.rule_id, dataset_id: host, column_name: '', dimension: 'Business rule', check_type: MULTI_CHECK,
        params_json: JSON.stringify(multiParams(tables, sql)), threshold_pct: thr, severity, is_active: initial?.is_active ?? true,
        description: name.trim(), version: initial?.version ?? 0,
      }, isNew ? 'Custom check created' : 'Custom check edited');
      d.closeDrawer();
      d.toast(`${id} saved${runNow ? '; checking ' + host + ' now' : ''}.`);
      autoSync(d.toast, d.reload);
      if (runNow) { d.go('run'); void startRun([host], `Checking ${host}`, '', d.reload); }
    } catch (e) { setErr(`Could not save: ${(e as Error).message}`); setSaving(false); }
  };
  const retire = async () => {
    if (!initial) return;
    setSaving(true);
    try { await saveRuleEdit({ ...initial, is_active: !initial.is_active }, initial.is_active ? 'Custom check retired' : 'Custom check activated'); d.closeDrawer(); d.toast(`${initial.rule_id} ${initial.is_active ? 'retired' : 'activated'}.`); autoSync(d.toast, d.reload); }
    catch (e) { setErr(`Could not save: ${(e as Error).message}`); setSaving(false); }
  };

  const others = d.datasets.filter((x) => !tables.some((t) => t.dataset_id === x.dataset_id));
  return (
    <>
      <div className="drawer-wide" hidden />
      <header><h2>{isNew ? 'New custom check' : `Edit ${initial.rule_id}`}</h2><button className="x" onClick={d.closeDrawer}>×</button></header>
      <div className="body">
        <div className="field"><label>Name of the check *</label>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Every online order has a customer" /></div>
        <div className="row2">
          <div className="field"><label>Belongs to (its rows are scored) *</label>
            <select value={host} disabled={!isNew} onChange={(e) => changeHost(e.target.value)}>
              {d.datasets.map((x) => <option key={x.dataset_id} value={x.dataset_id}>{x.dataset_id}{x.layer ? ` · ${x.layer}` : ''}</option>)}</select>
            <div className="hint">The score is the share of this dataset's rows that your SQL does not return.</div></div>
          <div className="row2" style={{ gap: 10 }}>
            <div className="field"><label>Severity</label>
              <select value={severity} onChange={(e) => setSeverity(e.target.value)}>{['Critical', 'Warning', 'Info'].map((s) => <option key={s}>{s}</option>)}</select></div>
            <div className="field"><label>Pass threshold %</label>
              <input type="number" min={0} max={100} step={0.1} value={threshold} onChange={(e) => setThreshold(e.target.value)} /></div>
          </div>
        </div>

        <div className="cc-h">1. Tables <span className="muted">({tables.length} of {MAX_TABLES}; at least 2)</span></div>
        {tables.map((t, i) => {
          const c = cols[t.dataset_id];
          const isHost = t.dataset_id === host;
          return (
            <div key={`${t.dataset_id}|${i}`} className="cc-table">
              <div className="cc-table-head">
                <span className="muted">SQL name</span>
                <input className="mono cc-alias" value={t.alias} onChange={(e) => setAlias(i, e.target.value)} aria-label={`SQL name of ${t.dataset_id}`} />
                <b>{t.dataset_id}</b>{isHost && <Badge cls="Info">rule's dataset</Badge>}
                <span style={{ flex: 1 }} />
                {!isHost && <button className="btn sm" onClick={() => removeTable(i)}>Remove</button>}
              </div>
              <div className="cc-cols">
                {c === 'loading' || c === undefined ? <span className="muted">Loading columns…</span>
                  : c === 'none' ? <span className="muted">No profile yet, so columns are not listed (the SQL is still checked when it runs). Profile the dataset in Datasets → Edit.</span>
                    : c.map((x) => (
                      <button key={x.column_name} type="button" className="cc-col" onClick={() => insert(`${t.alias}.${x.column_name}`)}
                        title={`${x.data_type} · ${x.null_pct}% empty · ${x.distinct_count.toLocaleString()} distinct. Click to insert.`}>
                        {x.column_name}<i>{x.data_type}</i></button>))}
              </div>
            </div>
          );
        })}
        {tables.length < MAX_TABLES && (
          <select className="addrule" value="" onChange={(e) => addTable(e.target.value)} aria-label="Add a table">
            <option value="">+ Add another table…</option>
            {[...new Set(others.map((x) => x.lakehouse))].sort().map((lh) => <optgroup key={lh} label={lh}>
              {others.filter((x) => x.lakehouse === lh).sort((a, b) => a.dataset_id.localeCompare(b.dataset_id)).map((x) => <option key={x.dataset_id} value={x.dataset_id}>{x.dataset_id}{x.layer ? ` · ${x.layer}` : ''}</option>)}
            </optgroup>)}
          </select>
        )}

        <div className="cc-h">2. SQL that returns the failing rows</div>
        <div className="row" style={{ gap: 8, marginBottom: 6 }}>
          <select className="addrule" value="" disabled={tables.length < 2} onChange={(e) => fillTemplate(e.target.value)} aria-label="Start from a template">
            <option value="">Start from a template…</option>
            {TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
          <span className="muted" style={{ fontSize: 12 }}>Click a column above to insert <span className="mono">name.column</span> where the cursor is.</span>
        </div>
        <textarea ref={area} className="cc-sql-edit mono" spellCheck={false} value={sql} onChange={(e) => setSql(e.target.value)} rows={9}
          placeholder={'SELECT orders.*\nFROM orders\nLEFT JOIN customers ON orders.customer_id = customers.customer_id\nWHERE customers.customer_id IS NULL'} aria-label="SQL" />
        <div className="hint">Spark SQL, one SELECT. Use the table names from step 1. <b>Every row your SQL returns is a failure</b> and goes to Quarantine. Include the rule's primary key in the result so a record can be traced.</div>
        {problems.errors.map((e) => <div key={e} role="alert" className="cc-msg bad">✕ {e}</div>)}
        {problems.warnings.map((e) => <div key={e} className="cc-msg warn">! {e}</div>)}
        {!problems.errors.length && !problems.warnings.length && sql.trim() && <div className="cc-msg ok">✓ The SQL and its column names look right. It is run in full at the next check run.</div>}

        <div className="cc-h">3. How it will be scored</div>
        <div className="muted" style={{ fontSize: 13 }}>
          Pass rate = (rows of <b>{host || 'the dataset'}</b> − failing rows) ÷ rows. The check passes when this is at least <b>{thrOk ? thr : '…'}%</b>. A {severity === 'Critical' ? 'Critical failure blocks a gated pipeline' : severity === 'Info' ? 'trend-only (Info) check sends nothing to Quarantine' : 'Warning does not block a pipeline'}.
        </div>
        {err && <div role="alert" style={{ color: 'var(--bad)', fontSize: 12, marginTop: 8 }}>{err}</div>}
      </div>
      <footer>
        {!isNew && <button className="btn" style={{ marginRight: 'auto', color: initial.is_active ? 'var(--bad)' : undefined }} disabled={saving} onClick={() => void retire()}>{initial.is_active ? 'Retire' : 'Activate'}</button>}
        <button className="btn" onClick={d.closeDrawer}>Cancel</button>
        <button className="btn" disabled={!canSave} onClick={() => void save(false)}>Save</button>
        <button className="btn pri" disabled={!canSave} onClick={() => void save(true)}>Save and run checks</button>
      </footer>
    </>
  );
}
