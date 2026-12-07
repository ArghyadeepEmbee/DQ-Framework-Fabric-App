import { useEffect, useMemo, useState } from 'react';
import {
  itemAccess, listDataAccessRoles, saveDataAccessRole, setModelAccess, setWorkspaceRole, workspaceAccess,
  type DataRoles, type GovAccess, type GovRun, type GovSummary, type ItemPolicy,
} from './api';
import { BulkTagBar, DeleteDialog, ItemTagsAndEndorsement, PolicyTab, TagChips, type Endorsement } from './GovControl';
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
export function WorkspaceDrawer({ data, wsId, runs, policy, endorsed, isAdminView, onChanged }: {
  data: GovSummary; wsId: string; runs: GovRun[] | null; policy: ItemPolicy | undefined; endorsed: Endorsement[]; isAdminView: boolean; onChanged: () => void;
}) {
  const d = useDq();
  const ws = data.workspaces.find((w) => w.id === wsId)!;
  const [tab, setTab] = useState<'items' | 'access' | 'policy'>('items');
  const [pol, setPol] = useState(policy);
  const [del, setDel] = useState<GovSummary['items'][number] | null>(null);
  const canDelete = ['Admin', 'Member', 'Contributor'].includes(ws.role);
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [item, setItem] = useState<GovSummary['items'][number] | null>(null);
  const [acc, setAcc] = useState<{ data: GovAccess | null; err: string } | null>(null);
  const [iacc, setIacc] = useState<{ id: string; data: Awaited<ReturnType<typeof itemAccess>> | null; err: string } | null>(null);

  const [tagOv, setTagOv] = useState<Map<string, { id: string; name: string }[]>>(new Map());
  const [sel, setSel] = useState<Set<string>>(new Set());
  const items = data.items.filter((i) => i.workspaceId === wsId).map((i) => (tagOv.has(i.id) ? { ...i, tags: tagOv.get(i.id)! } : i));
  const types = [...new Set(items.map((i) => i.type))].sort();
  const runOf = useMemo(() => new Map((runs ?? []).map((r) => [r.itemId, r])), [runs]);
  const modelOf = useMemo(() => new Map(data.models.map((m) => [m.id, m])), [data]);
  const shown = items.filter((i) => (!type || i.type === type) && (!q || i.name.toLowerCase().includes(q.toLowerCase()))).sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));

  useEffect(() => {
    if ((tab !== 'access' && !item) || acc) return;
    let live = true;
    workspaceAccess(wsId).then((x) => { if (live) setAcc({ data: x, err: x.error }); }).catch((e) => { if (live) setAcc({ data: null, err: (e as Error).message }); });
    return () => { live = false; };
  }, [tab, item, acc, wsId]);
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
            {item.type === 'SemanticModel' && iacc.data.source !== 'workspace'
              ? <ModelAccess wsId={wsId} item={item} rows={iacc.data.principals} onChanged={() => setIacc(null)} />
              : iacc.data.principals.length > 0 && <PrincipalTable rows={iacc.data.principals} perms />}
          </>}
          {item.type === 'Lakehouse' && <OneLakeRoles wsId={wsId} lakehouseId={item.id} acc={acc?.data ?? null} />}
          {iacc?.data?.source === 'workspace' && <WsAccess wsId={wsId} acc={acc} onChanged={() => setAcc(null)} />}
          <ItemTagsAndEndorsement item={item} canEdit={canDelete} endorsed={endorsed.find((e) => e.id === item.id)} isAdminView={isAdminView}
            onChanged={(tags) => setTagOv((m) => new Map(m).set(item.id, tags))} />
        </> : <>
          <div className="gov-seg" role="tablist">
            <button role="tab" aria-selected={tab === 'items'} className={tab === 'items' ? 'on' : ''} onClick={() => setTab('items')}>Items ({items.length})</button>
            <button role="tab" aria-selected={tab === 'access'} className={tab === 'access' ? 'on' : ''} onClick={() => setTab('access')}>Access</button>
            <button role="tab" aria-selected={tab === 'policy'} className={tab === 'policy' ? 'on' : ''} onClick={() => setTab('policy')}>Item policy{pol ? ' ✓' : ''}</button>
          </div>
          {tab === 'policy' && <PolicyTab data={data} wsId={wsId} myRole={ws.role} policy={pol}
            onSaved={(types) => { setPol(types.length ? { workspaceId: wsId, workspaceName: ws.name, allowedTypes: types, updatedBy: 'you', updatedAt: new Date().toISOString() } : undefined); onChanged(); }} />}
          {tab === 'policy' ? null : tab === 'items' ? <>
            <div className="gov-filters">
              <input type="search" placeholder="Filter items" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter items" />
              <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Item type"><option value="">All types</option>{types.map((t) => <option key={t} value={t}>{typeLabel(t)}</option>)}</select>
            </div>
            {sel.size > 0 && <BulkTagBar items={items.filter((i) => sel.has(i.id))} onClear={() => setSel(new Set())}
              onDone={(changed) => setTagOv((m) => { const n = new Map(m); changed.forEach((v, k) => n.set(k, v)); return n; })} />}
            <table><thead><tr>{canDelete && <th style={{ width: 28 }}><input type="checkbox" className="gov-pick" aria-label="Select all shown items" checked={shown.length > 0 && shown.every((i) => sel.has(i.id))}
              onChange={(e) => setSel(e.target.checked ? new Set(shown.map((i) => i.id)) : new Set())} /></th>}<th>Item</th><th>Type</th><th>Last run / refresh</th><th /></tr></thead><tbody>
              {shown.map((i) => <tr key={i.id}>
                {canDelete && <td><input type="checkbox" className="gov-pick" aria-label={`Select ${i.name}`} checked={sel.has(i.id)} onChange={() => setSel((s) => { const n = new Set(s); if (n.has(i.id)) n.delete(i.id); else n.add(i.id); return n; })} /></td>}
                <td><b>{i.name}</b>{!i.hasDescription && <div className="muted" style={{ fontSize: 12 }}>No description</div>}<TagChips tags={i.tags} />{endorsed.some((e) => e.id === i.id) && <> <Badge cls="Passed">{endorsed.find((e) => e.id === i.id)!.endorsement}</Badge></>}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{typeLabel(i.type)}</td><td>{status(i)}</td>
                <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}><button className="btn sm" onClick={() => setItem(i)}>Details</button>
                  {canDelete && <> <button className="btn sm danger" onClick={() => setDel(i)} aria-label={`Delete ${i.name}`}>Delete</button></>}</td></tr>)}
              {!shown.length && <tr><td colSpan={5} className="empty">No items match.</td></tr>}
            </tbody></table>
          </> : <WsAccess wsId={wsId} acc={acc} onChanged={() => setAcc(null)} />}
        </>}
      </div>
      <footer><button className="btn" onClick={d.closeDrawer}>Close</button></footer>
      {del && <DeleteDialog data={data} item={del} onClose={() => setDel(null)} onDeleted={() => { setDel(null); d.closeDrawer(); onChanged(); }} />}
    </div>
  );
}

const ROLES = ['Admin', 'Member', 'Contributor', 'Viewer'];
const ROLE_HELP: Record<string, string> = { Admin: 'everything, including access', Member: 'edit and share, add Members and below', Contributor: 'create and edit items', Viewer: 'read only' };

/** Workspace roles; Admins and Members of the workspace can add, change and remove them here. */
function WsAccess({ wsId, acc, onChanged }: { wsId: string; acc: { data: GovAccess | null; err: string } | null; onChanged: () => void }) {
  const d = useDq();
  const [who, setWho] = useState('');
  const [kind, setKind] = useState('User');
  const [role, setRole] = useState('Viewer');
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  if (!acc) return <p className="muted">Reading who has access…</p>;
  if (acc.err) return <div className="banner bad">{acc.err}</div>;
  const rows = acc.data?.principals ?? [];
  const can = !!acc.data?.canManage;
  const grantable = acc.data?.myRole === 'Admin' ? ROLES : ROLES.slice(1);
  const by = (r: string) => rows.filter((p) => p.role === r).length;
  const run = async (key: string, f: () => Promise<{ ok: boolean; message: string }>) => {
    setBusy(key); setErr('');
    try {
      const r = await f();
      if (r.ok) { d.toast(r.message); setConfirm(''); setEdit({}); setWho(''); onChanged(); } else setErr(r.message);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  };
  const isEmail = /@/.test(who);
  return <>
    <h4 style={{ margin: '14px 0 6px' }}>Workspace roles</h4>
    <p className="muted" style={{ marginTop: 0 }}>{rows.length} with access · {ROLES.map((r) => `${by(r)} ${r.toLowerCase()}`).join(' · ')}
      {!can && acc.data?.myRole && <> · you are {acc.data.myRole}, so you can view but not change roles</>}</p>
    {err && <div className="banner bad">{err}</div>}
    {can && <div className="gov-addrow">
      <input placeholder={kind === 'User' ? 'Person\'s e-mail' : 'Object id (from Entra ID)'} value={who} onChange={(e) => setWho(e.target.value)} aria-label="Who to add" />
      <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Kind"><option value="User">Person</option><option value="Group">Group</option><option value="ServicePrincipal">App</option></select>
      <select value={role} onChange={(e) => setRole(e.target.value)} aria-label="Role">{grantable.map((r) => <option key={r} value={r}>{r}</option>)}</select>
      <button className="btn pri sm" disabled={!who.trim() || !!busy || (kind === 'User' && !isEmail)} onClick={() => run('add', () => setWorkspaceRole(wsId, 'add', who.trim(), kind, role))}>{busy === 'add' ? 'Adding…' : 'Add'}</button>
      <span className="hint">{role}: {ROLE_HELP[role]}</span>
    </div>}
    <table><thead><tr><th>Name</th><th>Kind</th><th>Role</th>{can && <th />}</tr></thead><tbody>
      {rows.map((p) => {
        const pending = edit[p.id];
        return <tr key={p.id}>
          <td><b>{p.name}</b>{p.email && p.email !== p.name.toLowerCase() && <div className="muted" style={{ fontSize: 12 }}>{p.email}</div>}</td>
          <td>{TYPE_LABEL[p.type] ?? p.type}</td>
          <td>{can && (grantable.includes(p.role) || acc.data?.myRole === 'Admin')
            ? <select className="assign-sel" value={pending ?? p.role} onChange={(e) => setEdit({ [p.id]: e.target.value })} aria-label={`Role of ${p.name}`}>{grantable.map((r) => <option key={r} value={r}>{r}</option>)}</select>
            : <Badge cls={p.role === 'Admin' ? 'Passed' : p.role === 'Viewer' ? 'neutral' : 'Info'}>{p.role}</Badge>}</td>
          {can && <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
            {pending && pending !== p.role ? <>
              <button className="btn pri sm" disabled={!!busy} onClick={() => run(p.id, () => setWorkspaceRole(wsId, 'update', p.id, p.type, pending))}>{busy === p.id ? 'Saving…' : 'Save'}</button>{' '}
              <button className="btn sm" onClick={() => setEdit({})}>Cancel</button></>
              : confirm === p.id ? <>
                <span className="muted" style={{ fontSize: 12 }}>Remove access? </span>
                <button className="btn sm danger" disabled={!!busy} onClick={() => run(p.id, () => setWorkspaceRole(wsId, 'remove', p.id, p.type, ''))}>{busy === p.id ? 'Removing…' : 'Remove'}</button>{' '}
                <button className="btn sm" onClick={() => setConfirm('')}>Cancel</button></>
              : (grantable.includes(p.role) || acc.data?.myRole === 'Admin') && <button className="btn sm danger" onClick={() => setConfirm(p.id)}>Remove</button>}
          </td>}
        </tr>;
      })}
      {!rows.length && <tr><td colSpan={can ? 4 : 3} className="empty">Nobody listed.</td></tr>}
    </tbody></table>
  </>;
}

const MODEL_RIGHTS: { v: string; label: string }[] = [
  { v: 'Read', label: 'Read' }, { v: 'ReadExplore', label: 'Read + Build' }, { v: 'ReadReshare', label: 'Read + Reshare' }, { v: 'ReadReshareExplore', label: 'Read + Reshare + Build' },
];
const rightOf = (perms: string[]) => (perms.includes('Read') ? `Read${perms.includes('Reshare') ? 'Reshare' : ''}${perms.includes('Explore') ? 'Explore' : ''}` : '');

/** Direct users of a semantic model: grant, change or remove (people with Write come from a workspace role). */
function ModelAccess({ wsId, item, rows, onChanged }: { wsId: string; item: { id: string; name: string }; rows: GovAccess['principals']; onChanged: () => void }) {
  const d = useDq();
  const [who, setWho] = useState('');
  const [right, setRight] = useState('Read');
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const run = async (key: string, email: string, r: string, isNew: boolean) => {
    setBusy(key); setErr('');
    try {
      const res = await setModelAccess(wsId, item.id, email, r, isNew);
      if (res.ok) { d.toast(res.message); setEdit({}); setWho(''); onChanged(); } else setErr(res.message);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  };
  return <>
    {err && <div className="banner bad">{err}</div>}
    <div className="gov-addrow">
      <input placeholder="Person's e-mail" value={who} onChange={(e) => setWho(e.target.value)} aria-label="Person to grant access" />
      <select value={right} onChange={(e) => setRight(e.target.value)} aria-label="Permission">{MODEL_RIGHTS.map((r) => <option key={r.v} value={r.v}>{r.label}</option>)}</select>
      <button className="btn pri sm" disabled={!/@/.test(who) || !!busy} onClick={() => run('add', who.trim(), right, true)}>{busy === 'add' ? 'Granting…' : 'Grant access'}</button>
      <span className="hint">Build lets them make their own reports on {item.name}.</span>
    </div>
    <table><thead><tr><th>Name</th><th>Permissions</th><th /></tr></thead><tbody>
      {rows.map((p) => {
        const fromRole = p.permissions.includes('Write') || p.permissions.includes('Owner');
        const email = p.email || p.name;
        const pending = edit[p.id];
        return <tr key={p.id}>
          <td><b>{p.name}</b><div className="muted" style={{ fontSize: 12 }}>{TYPE_LABEL[p.type] ?? p.type}</div></td>
          <td>{fromRole ? <>{p.permissions.map((x) => PERM_LABEL[x] ?? x).join(', ')}<div className="muted" style={{ fontSize: 12 }}>from a workspace role</div></>
            : <select className="assign-sel" value={pending ?? rightOf(p.permissions)} onChange={(e) => setEdit({ [p.id]: e.target.value })} aria-label={`Permission of ${p.name}`}>
              {MODEL_RIGHTS.map((r) => <option key={r.v} value={r.v}>{r.label}</option>)}</select>}</td>
          <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>{!fromRole && p.type === 'User' && (pending && pending !== rightOf(p.permissions)
            ? <><button className="btn pri sm" disabled={!!busy} onClick={() => run(p.id, email, pending, false)}>Save</button>{' '}<button className="btn sm" onClick={() => setEdit({})}>Cancel</button></>
            : <button className="btn sm danger" disabled={!!busy} onClick={() => { if (window.confirm(`Remove ${email}'s access to ${item.name}?`)) void run(p.id, email, 'None', false); }}>{busy === p.id ? 'Removing…' : 'Remove'}</button>)}</td>
        </tr>;
      })}
      {!rows.length && <tr><td colSpan={3} className="empty">No direct users.</td></tr>}
    </tbody></table>
  </>;
}

/** OneLake security roles of a lakehouse: which tables and folders each role may read, and who is in it. */
function OneLakeRoles({ wsId, lakehouseId, acc }: { wsId: string; lakehouseId: string; acc: GovAccess | null }) {
  const d = useDq();
  const [st, setSt] = useState<{ data: DataRoles | null; err: string } | null>(null);
  const [form, setForm] = useState<{ original: string; name: string; paths: string[]; members: string[] } | null>(null);
  const [extra, setExtra] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (st) return;
    let live = true;
    listDataAccessRoles(wsId, lakehouseId).then((x) => { if (live) setSt({ data: x, err: '' }); }).catch((e) => { if (live) setSt({ data: null, err: (e as Error).message }); });
    return () => { live = false; };
  }, [st, wsId, lakehouseId]);
  const people = acc?.principals ?? [];
  const nameOf = (id: string) => people.find((p) => p.id.toLowerCase() === id.toLowerCase())?.name ?? id;
  const save = async (remove: boolean, f = form) => {
    if (!f) return;
    setBusy(true); setErr('');
    try {
      const r = await saveDataAccessRole(wsId, lakehouseId, f.original, f.name, f.paths, f.members, remove);
      if (r.ok) { d.toast(r.message); setForm(null); setSt(null); } else setErr(r.message);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  return (
    <div style={{ marginTop: 18 }}>
      <h4 style={{ margin: '0 0 4px' }}>OneLake security roles</h4>
      <p className="muted" style={{ marginTop: 0, fontSize: 12.5 }}>Roles limit which tables and folders Viewers and people with a direct share can read. Admins, Members and Contributors always see all data.</p>
      {!st && <p className="muted">Reading roles…</p>}
      {st?.err && <div className="banner bad">{st.err}</div>}
      {st?.data && !st.data.enabled && <div className="banner">{st.data.error}</div>}
      {err && <div className="banner bad">{err}</div>}
      {st?.data?.enabled && !form && <>
        <table><thead><tr><th>Role</th><th>Can read</th><th>Members</th><th /></tr></thead><tbody>
          {st.data.roles.map((r) => <tr key={r.name}>
            <td><b>{r.name}</b></td>
            <td style={{ fontSize: 12.5 }}>{r.paths.map((p) => (p === '*' ? 'Whole lakehouse' : p)).join(', ') || '—'}</td>
            <td style={{ fontSize: 12.5 }}>{[...r.members.map(nameOf), ...r.itemMembers.map(() => 'People with item access')].filter((x, i, a) => a.indexOf(x) === i).join(', ') || '—'}</td>
            <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
              <button className="btn sm" onClick={() => setForm({ original: r.name, name: r.name, paths: r.paths, members: r.members })}>Edit</button>{' '}
              <button className="btn sm danger" disabled={busy} onClick={() => { if (window.confirm(`Delete the role ${r.name}? Its members lose the access it gives.`)) void save(true, { original: r.name, name: r.name, paths: [], members: [] }); }}>Delete</button></td>
          </tr>)}
          {!st.data.roles.length && <tr><td colSpan={4} className="empty">No roles yet.</td></tr>}
        </tbody></table>
        <button className="btn sm" style={{ marginTop: 8 }} onClick={() => setForm({ original: '', name: '', paths: [], members: [] })}>New role</button>
      </>}
      {form && st?.data && <div className="card" style={{ marginTop: 8 }}>
        <div className="field"><label>Role name</label>
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. SalesReaders" />
          <div className="hint">Letters and digits only, starting with a letter.</div></div>
        <div className="field"><label>Can read</label>
          <div className="gov-checks">
            <label><input type="checkbox" checked={form.paths.includes('*')} onChange={() => setForm({ ...form, paths: toggle(form.paths, '*') })} /> Whole lakehouse</label>
            {!form.paths.includes('*') && [...new Set([...st.data.paths, ...form.paths.filter((p) => p !== '*')])].map((p) => <label key={p}>
              <input type="checkbox" checked={form.paths.includes(p)} onChange={() => setForm({ ...form, paths: toggle(form.paths, p) })} /> {p}</label>)}
          </div>
          {!form.paths.includes('*') && <div className="gov-addrow" style={{ marginTop: 6 }}>
            <input placeholder="/Files/folder" value={extra} onChange={(e) => setExtra(e.target.value)} aria-label="Folder path" />
            <button className="btn sm" disabled={!/^\/(Files|Tables)\//.test(extra)} onClick={() => { setForm({ ...form, paths: toggle(form.paths, extra.trim()) }); setExtra(''); }}>Add folder</button></div>}
        </div>
        <div className="field"><label>Members</label>
          {!acc ? <p className="muted">Reading workspace people…</p> : <div className="gov-checks">
            {people.filter((p) => p.type === 'User' || p.type === 'Group').map((p) => <label key={p.id}>
              <input type="checkbox" checked={form.members.some((m) => m.toLowerCase() === p.id.toLowerCase())} onChange={() => setForm({ ...form, members: toggle(form.members, p.id) })} /> {p.name} <span className="muted">· {p.role}</span></label>)}
          </div>}
          <div className="hint">People need at least Viewer on the workspace (or a direct share of the lakehouse) to use a role.</div></div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn pri sm" disabled={busy || !form.name || !form.paths.length} onClick={() => void save(false)}>{busy ? 'Saving…' : form.original ? 'Save role' : 'Create role'}</button>
          <button className="btn sm" onClick={() => setForm(null)} disabled={busy}>Cancel</button></div>
      </div>}
    </div>
  );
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
