import { useEffect, useMemo, useState } from 'react';
import { itemAccess, workspaceAccess, type GovAccess, type GovRun, type GovSummary } from './api';
import { RUN_GROUPS, estateMatrix, runGroup, shade, typeLabel, wsName, wsUrl, type Health, type RunGroup } from './govInsights';
import { useDq } from './store';
import { Badge } from './ui';

const when = (t: string) => (t ? new Date(t).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const ago = (t: string, now: number) => {
  if (!t) return '';
  const m = Math.round((now - Date.parse(t)) / 60000);
  return m < 60 ? `${Math.max(1, m)} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const RUN_CLS: Record<RunGroup, string> = { ok: 'Passed', failed: 'Failed', running: 'Info', cancelled: 'neutral', never: 'neutral' };
const RUN_LABEL: Record<string, string> = { Completed: 'Succeeded', Failed: 'Failed', InProgress: 'Running', NotStarted: 'Queued', Cancelled: 'Cancelled', Deduped: 'Skipped', NoAccess: 'No access' };

export function RunBadge({ run }: { run?: GovRun }) {
  if (!run || !run.status) return <span className="muted">Never run</span>;
  return <Badge cls={RUN_CLS[runGroup(run.status)]}>{RUN_LABEL[run.status] ?? run.status}</Badge>;
}

/** Latest-run health as one thin stacked bar (2px gaps), with the counts in the tooltip. */
export function RunBar({ h }: { h: Health }) {
  const total = RUN_GROUPS.reduce((a, g) => a + h[g.key], 0);
  if (!total) return <span className="muted" style={{ fontSize: 12 }}>No pipelines or notebooks</span>;
  const tip = RUN_GROUPS.filter((g) => h[g.key]).map((g) => `${g.label}: ${h[g.key]}`).join(' · ');
  return (
    <span className="gov-runbar" title={tip} aria-label={tip}>
      {RUN_GROUPS.filter((g) => h[g.key]).map((g) => <i key={g.key} className={`rb-${g.key}`} style={{ flexGrow: h[g.key] }} />)}
    </span>
  );
}
export function RunLegend() {
  return <span className="gov-legend">{RUN_GROUPS.map((g) => <span key={g.key}><i className={`rb-${g.key}`} />{g.label}</span>)}</span>;
}

/** Every workspace as a row, item types as columns (counts shaded light to dark), plus the health of the latest runs. */
export function EstateMap({ data, runs, onOpen }: { data: GovSummary; runs: GovRun[] | null; onOpen: (wsId: string) => void }) {
  const m = useMemo(() => estateMatrix(data, runs ?? [], 7), [data, runs]);
  const [q, setQ] = useState('');
  const match = m.rows.filter((r) => !q || r.ws.name.toLowerCase().includes(q.toLowerCase()));
  const rows = match.filter((r) => r.total > 0);
  const empty = match.filter((r) => r.total === 0);
  const cell = (n: number, label: string, ws: string) => {
    const s = shade(n, m.max);
    return <td key={label} className={`gov-heat h${s}`} title={`${ws} · ${label}: ${n}`}>{n || ''}</td>;
  };
  return (
    <div className="card" style={{ padding: 0, marginTop: 16 }}>
      <div className="gov-cardhead">
        <div><h3>Estate map</h3><span className="muted" style={{ fontSize: 12.5 }}>items per workspace and type · latest run of pipelines, notebooks and jobs · select a workspace for its items and access</span></div>
        <input type="search" placeholder="Filter workspaces" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter the estate map" />
      </div>
      <div className="gov-legendrow">
        <span className="gov-legend"><span className="muted">Items</span>{[1, 2, 3, 4, 5].map((s) => <i key={s} className={`gov-heat h${s}`} />)}<span className="muted">more</span></span>
        <RunLegend />
        {!runs && <span className="muted" style={{ fontSize: 12 }}>Reading run history…</span>}
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="gov-matrix">
          <thead><tr><th>Workspace</th>{m.types.map((t) => <th key={t} className="num" title={typeLabel(t)}>{typeLabel(t)}</th>)}
            {m.hasOther && <th className="num">Other</th>}<th className="num">Total</th><th style={{ minWidth: 170 }}>Latest runs</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.ws.id} className="click" onClick={() => onOpen(r.ws.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(r.ws.id); }}>
                <td><b>{r.ws.name}</b><div className="muted" style={{ fontSize: 12 }}>{r.ws.role}</div></td>
                {m.types.map((t) => cell(r.cells[t], typeLabel(t), r.ws.name))}
                {m.hasOther && cell(r.other, 'Other types', r.ws.name)}
                <td className="num"><b>{r.total}</b></td>
                <td>{runs ? <RunBar h={r.health} /> : <span className="muted">…</span>}{r.health.failed > 0 && <div style={{ fontSize: 12, color: 'var(--bad)' }}>{r.health.failed} failed</div>}</td>
              </tr>))}
            {empty.length > 0 && <tr><td colSpan={m.types.length + (m.hasOther ? 4 : 3)} className="muted" style={{ fontSize: 12.5 }}>
              {empty.length} empty workspace{empty.length === 1 ? '' : 's'}: {empty.map((r, i) => <span key={r.ws.id}>{i > 0 && ', '}<button className="link" onClick={() => onOpen(r.ws.id)}>{r.ws.name}</button></span>)}</td></tr>}
            {!match.length && <tr><td colSpan={m.types.length + 4} className="empty">No workspaces match.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Latest run of each pipeline / notebook / job, failures first, filterable by status. */
export function RunsCard({ data, runs, onOpen }: { data: GovSummary; runs: { runs: GovRun[]; checked: number; skipped: number } | null; onOpen: (wsId: string) => void }) {
  const [f, setF] = useState<RunGroup | 'all'>('all');
  const [all, setAll] = useState(false);
  const [now] = useState(() => Date.now());
  const items = useMemo(() => new Map(data.items.map((i) => [i.id, i])), [data]);
  if (!runs) return <div className="card" style={{ marginTop: 16 }}><h3>Latest runs</h3><p className="muted">Reading the run history of your pipelines, notebooks and jobs…</p></div>;
  const counts = Object.fromEntries(RUN_GROUPS.map((g) => [g.key, runs.runs.filter((r) => runGroup(r.status) === g.key).length])) as Record<RunGroup, number>;
  const order: Record<RunGroup, number> = { failed: 0, running: 1, ok: 2, cancelled: 3, never: 4 };
  const list = runs.runs.filter((r) => f === 'all' || runGroup(r.status) === f)
    .sort((a, b) => order[runGroup(a.status)] - order[runGroup(b.status)] || b.start.localeCompare(a.start));
  const shown = all ? list : list.slice(0, 25);
  return (
    <div className="card" style={{ padding: 0, marginTop: 16 }}>
      <div className="gov-cardhead"><div><h3>Latest runs</h3><span className="muted" style={{ fontSize: 12.5 }}>{runs.checked} pipelines, notebooks, Spark jobs and dataflows{runs.skipped ? ` (${runs.skipped} more not checked)` : ''}</span></div>
        <div className="gov-chips">
          <button className={`chip ${f === 'all' ? 'on' : ''}`} onClick={() => setF('all')}>All {runs.runs.length}</button>
          {RUN_GROUPS.filter((g) => counts[g.key]).map((g) => <button key={g.key} className={`chip ${f === g.key ? 'on' : ''}`} onClick={() => setF(g.key)}><i className={`dot rb-${g.key}`} />{g.label} {counts[g.key]}</button>)}
        </div>
      </div>
      <table><thead><tr><th>Item</th><th>Type</th><th>Workspace</th><th>Last run</th><th>Started</th><th className="num">Failed (last 10)</th></tr></thead><tbody>
        {shown.map((r) => { const it = items.get(r.itemId); return (
          <tr key={r.itemId}>
            <td><b>{it?.name ?? r.itemId}</b>{r.failure && <div className="muted gov-clip" style={{ fontSize: 12 }} title={r.failure}>{r.failure}</div>}</td>
            <td>{typeLabel(it?.type ?? '')}</td>
            <td><button className="link" onClick={() => onOpen(r.workspaceId)}>{wsName(data, r.workspaceId)}</button></td>
            <td><RunBadge run={r} />{r.invoke && <div className="muted" style={{ fontSize: 12 }}>{r.invoke === 'Scheduled' ? 'Scheduled' : 'Manual'}</div>}</td>
            <td style={{ whiteSpace: 'nowrap' }}>{when(r.start)}<div className="muted" style={{ fontSize: 12 }}>{ago(r.start, now)}</div></td>
            <td className="num">{r.recent ? <span style={{ color: r.recentFailed ? 'var(--bad)' : 'inherit', fontWeight: r.recentFailed ? 600 : 400 }}>{r.recentFailed} of {r.recent}</span> : '—'}</td>
          </tr>); })}
        {!shown.length && <tr><td colSpan={6} className="empty">No runs in this group.</td></tr>}
      </tbody></table>
      {list.length > 25 && <div style={{ padding: '10px 18px' }}><button className="btn sm" onClick={() => setAll((x) => !x)}>{all ? 'Show fewer' : `Show all ${list.length}`}</button></div>}
    </div>
  );
}

const PERM_LABEL: Record<string, string> = { Read: 'Read', Write: 'Write', Reshare: 'Reshare', Explore: 'Build', Execute: 'Execute', ReadAll: 'Read all data', Owner: 'Owner' };

/** Drawer: one workspace's items (with last run or refresh) and who has access, down to a single item. */
export function WorkspaceDrawer({ data, wsId, runs }: { data: GovSummary; wsId: string; runs: GovRun[] | null }) {
  const d = useDq();
  const ws = data.workspaces.find((w) => w.id === wsId)!;
  const [tab, setTab] = useState<'items' | 'access'>('items');
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [item, setItem] = useState<GovSummary['items'][number] | null>(null);
  const [acc, setAcc] = useState<{ data: GovAccess | null; err: string } | null>(null);
  const [iacc, setIacc] = useState<{ id: string; data: Awaited<ReturnType<typeof itemAccess>> | null; err: string } | null>(null);

  const items = data.items.filter((i) => i.workspaceId === wsId);
  const types = [...new Set(items.map((i) => i.type))].sort();
  const runOf = useMemo(() => new Map((runs ?? []).map((r) => [r.itemId, r])), [runs]);
  const modelOf = useMemo(() => new Map(data.models.map((m) => [m.id, m])), [data]);
  const shown = items.filter((i) => (!type || i.type === type) && (!q || i.name.toLowerCase().includes(q.toLowerCase()))).sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));

  useEffect(() => {
    if (tab !== 'access' || acc) return;
    let live = true;
    workspaceAccess(wsId).then((x) => { if (live) setAcc({ data: x, err: x.error }); }).catch((e) => { if (live) setAcc({ data: null, err: (e as Error).message }); });
    return () => { live = false; };
  }, [tab, acc, wsId]);
  useEffect(() => {
    if (!item || iacc?.id === item.id) return;
    let live = true;
    itemAccess(wsId, item.id, item.type).then((x) => { if (live) setIacc({ id: item.id, data: x, err: '' }); })
      .catch((e) => { if (live) setIacc({ id: item.id, data: null, err: (e as Error).message }); });
    return () => { live = false; };
  }, [item, iacc, wsId]);

  const status = (i: GovSummary['items'][number]) => {
    const r = runOf.get(i.id);
    if (r) return <><RunBadge run={r} /><div className="muted" style={{ fontSize: 12 }}>{when(r.start)}</div></>;
    const m = modelOf.get(i.id);
    if (m) return m.refreshable ? <><Badge cls={m.lastStatus === 'Completed' ? 'Passed' : m.lastStatus === 'Failed' ? 'Failed' : 'neutral'}>{m.lastStatus === 'Completed' ? 'Refreshed' : m.lastStatus || 'No refresh yet'}</Badge>
      <div className="muted" style={{ fontSize: 12 }}>{when(m.lastRefresh)}</div></> : <span className="muted">Not refreshable</span>;
    return <span className="muted">—</span>;
  };

  return (
    <div className="wide">
      <header><h2>{ws.name}</h2><button className="x" onClick={d.closeDrawer}>×</button></header>
      <div className="body">
        <p className="muted" style={{ marginTop: 0 }}>Your role: <b>{ws.role || '—'}</b> · {ws.items} items · {ws.licensing || 'licence unknown'}{ws.region ? ` · ${ws.region}` : ''} · <a className="link" href={wsUrl(ws.id)} target="_blank" rel="noreferrer">Open in Fabric</a></p>
        {item ? <>
          <button className="btn sm" onClick={() => setItem(null)}>← All items</button>
          <h3 style={{ margin: '14px 0 2px' }}>{item.name}</h3>
          <p className="muted" style={{ marginTop: 0 }}>{typeLabel(item.type)} · {item.hasDescription ? 'has a description' : 'no description'}</p>
          {(!iacc || iacc.id !== item.id) && <p className="muted">Reading who has access…</p>}
          {iacc?.id === item.id && iacc.err && <div className="banner bad">{iacc.err}</div>}
          {iacc?.id === item.id && iacc.data && <>
            {iacc.data.note && <div className="banner">{iacc.data.note}</div>}
            {iacc.data.source === 'workspace'
              ? <p className="muted">Everyone with a workspace role below can open this item (Viewer reads, Contributor and up edit).</p>
              : <p className="muted">{iacc.data.source === 'admin' ? 'Everyone with access to this item and their permissions (Fabric administrator view).' : 'Direct users of this semantic model and their permissions.'}</p>}
            {iacc.data.principals.length > 0 && <PrincipalTable rows={iacc.data.principals} perms />}
          </>}
          {iacc?.data?.source === 'workspace' && <WsAccess acc={acc} onLoad={() => setTab('access')} />}
        </> : <>
          <div className="gov-seg" role="tablist">
            <button role="tab" aria-selected={tab === 'items'} className={tab === 'items' ? 'on' : ''} onClick={() => setTab('items')}>Items ({items.length})</button>
            <button role="tab" aria-selected={tab === 'access'} className={tab === 'access' ? 'on' : ''} onClick={() => setTab('access')}>Access</button>
          </div>
          {tab === 'items' ? <>
            <div className="gov-filters">
              <input type="search" placeholder="Filter items" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter items" />
              <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Item type"><option value="">All types</option>{types.map((t) => <option key={t} value={t}>{typeLabel(t)}</option>)}</select>
            </div>
            <table><thead><tr><th>Item</th><th>Type</th><th>Last run / refresh</th><th /></tr></thead><tbody>
              {shown.map((i) => <tr key={i.id}>
                <td><b>{i.name}</b>{!i.hasDescription && <div className="muted" style={{ fontSize: 12 }}>No description</div>}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{typeLabel(i.type)}</td><td>{status(i)}</td>
                <td><button className="btn sm" onClick={() => setItem(i)}>Access</button></td></tr>)}
              {!shown.length && <tr><td colSpan={4} className="empty">No items match.</td></tr>}
            </tbody></table>
          </> : <WsAccess acc={acc} />}
        </>}
      </div>
      <footer><button className="btn" onClick={d.closeDrawer}>Close</button></footer>
    </div>
  );
}

function WsAccess({ acc, onLoad }: { acc: { data: GovAccess | null; err: string } | null; onLoad?: () => void }) {
  if (!acc) return onLoad ? <button className="btn sm" style={{ marginTop: 10 }} onClick={onLoad}>Show workspace roles</button> : <p className="muted">Reading who has access…</p>;
  if (acc.err) return <div className="banner bad">{acc.err}</div>;
  const rows = acc.data?.principals ?? [];
  const by = (r: string) => rows.filter((p) => p.role === r).length;
  return <>
    <h4 style={{ margin: '14px 0 6px' }}>Workspace roles</h4>
    <p className="muted" style={{ marginTop: 0 }}>{rows.length} with access · {['Admin', 'Member', 'Contributor', 'Viewer'].map((r) => `${by(r)} ${r.toLowerCase()}`).join(' · ')}</p>
    <PrincipalTable rows={rows} />
  </>;
}

const TYPE_LABEL: Record<string, string> = { User: 'Person', Group: 'Group', ServicePrincipal: 'App', ServicePrincipalProfile: 'App profile', App: 'App' };
function PrincipalTable({ rows, perms = false }: { rows: GovAccess['principals']; perms?: boolean }) {
  return (
    <table><thead><tr><th>Name</th><th>Kind</th><th>{perms ? 'Permissions' : 'Role'}</th></tr></thead><tbody>
      {rows.map((p) => <tr key={`${p.id}-${p.role}`}>
        <td><b>{p.name}</b>{p.email && p.email !== p.name.toLowerCase() && <div className="muted" style={{ fontSize: 12 }}>{p.email}</div>}</td>
        <td>{TYPE_LABEL[p.type] ?? p.type}</td>
        <td>{perms ? (p.permissions.length ? p.permissions.map((x) => PERM_LABEL[x] ?? x).join(', ') : '—')
          : <Badge cls={p.role === 'Admin' ? 'Passed' : p.role === 'Viewer' ? 'neutral' : 'Info'}>{p.role}</Badge>}</td></tr>)}
      {!rows.length && <tr><td colSpan={3} className="empty">Nobody listed.</td></tr>}
    </tbody></table>
  );
}
