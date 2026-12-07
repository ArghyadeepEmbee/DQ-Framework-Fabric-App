import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  currentUser, governanceAdmin, governanceRuns, governanceSummary, listAssignments, listDatasetSettings, listItemPolicies,
  type Assignment, type DatasetSetting, type GovAdmin, type GovRuns, type GovSummary, type ItemPolicy,
} from './api';
import { CleanupCard, TagsCard, TenantSettingsCard } from './GovControl';
import { EstateMap, RunsCard, WorkspaceDrawer } from './GovEstate';
import { FABRIC_URL, STALE_DAYS, insights, policyViolations, runGroup, runHealth, typeLabel, wsName, wsUrl } from './govInsights';
import { useDq } from './store';
import { Badge, ErrorCard, Loading, StatusBadge, fmt, scoreColor } from './ui';

const when = (t: string) => (t ? new Date(t).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
const ROLE_ORDER = ['Admin', 'Member', 'Contributor', 'Viewer'];

/**
 * Governance (like OneLake catalog → Govern): the user's data estate read with their own Fabric permissions, recommended
 * actions, data quality ownership, and the tenant-wide view (labels, endorsement, domains) for Fabric administrators.
 */
export function GovernanceView() {
  const d = useDq();
  const [attempt, setAttempt] = useState(0);
  const [g, setG] = useState<{ key: number; data: GovSummary | null; err: string } | null>(null);
  const [adm, setAdm] = useState<{ key: number; data: GovAdmin | null; err: string } | null>(null);
  const [me, setMe] = useState('');
  const [settings, setSettings] = useState<DatasetSetting[]>([]);
  const [mineAssigned, setMineAssigned] = useState<Assignment[]>([]);
  const [wsFilter, setWsFilter] = useState('');
  const [runsRes, setRunsRes] = useState<{ key: number; data: GovRuns | null } | null>(null);
  const [policies, setPolicies] = useState<ItemPolicy[]>([]);
  const [polKey, setPolKey] = useState(0);
  useEffect(() => {
    let live = true;
    listItemPolicies().then((p) => { if (live) setPolicies(p); }).catch(() => { /* policies unavailable: nothing flagged */ });
    return () => { live = false; };
  }, [polKey]);

  useEffect(() => {
    let live = true;
    const refresh = attempt > 0;
    governanceSummary(refresh).then((x) => {
      if (!live) return;
      setG({ key: attempt, data: x, err: '' });
      // run history after the estate is known (the server reuses the estate it just read)
      governanceRuns(refresh).then((r) => { if (live) setRunsRes({ key: attempt, data: r }); }).catch(() => { if (live) setRunsRes({ key: attempt, data: null }); });
    }).catch((e) => { if (live) setG({ key: attempt, data: null, err: (e as Error).message }); });
    governanceAdmin(refresh).then((x) => { if (live) setAdm({ key: attempt, data: x, err: '' }); })
      .catch((e) => { if (live) setAdm({ key: attempt, data: null, err: (e as Error).message }); });
    return () => { live = false; };
  }, [attempt]);
  useEffect(() => {
    let live = true;
    currentUser().then((e) => { if (live) setMe(e); });
    listDatasetSettings().then((s) => { if (live) setSettings(s); }).catch(() => { /* contacts unavailable */ });
    Promise.all([currentUser(), listAssignments()]).then(([e, a]) => { if (live) setMineAssigned(a.filter((x) => x.assignedTo === e)); }).catch(() => { /* none */ });
    return () => { live = false; };
  }, []);

  const cur = g?.key === attempt ? g : null;
  const data = cur?.data ?? null;
  const ins = useMemo(() => (data ? insights(data, me) : null), [data, me]);

  // data quality ownership: datasets where the user is data owner or data engineer
  const dqOwned = useMemo(() => {
    if (!me) return [];
    return d.datasets.map((ds) => {
      const s = settings.find((x) => x.datasetId === ds.dataset_id);
      const roles = [(s?.dataOwner || ds.owner_email).toLowerCase() === me ? 'Data owner' : '', s?.dataEngineer1 === me || s?.dataEngineer2 === me ? 'Data engineer' : ''].filter(Boolean);
      const last = d.scores.find((x) => x.dataset_id === ds.dataset_id);
      const open = d.qcounts.filter((q) => q.dataset_id === ds.dataset_id).reduce((a, b) => a + b.n, 0);
      return { ds, roles, last, open };
    }).filter((x) => x.roles.length);
  }, [d.datasets, d.scores, d.qcounts, settings, me]);

  if (!cur) return <Loading what="your data estate (workspaces, items, semantic models)" />;
  if (cur.err || !data || !ins) return <ErrorCard error={`Could not read your data estate: ${cur.err}`} onRetry={() => setAttempt((a) => a + 1)} />;

  const list = (title: string, rows: ReactNode, note?: string) => d.openDrawer(<>
    <header><h2>{title}</h2><button className="x" onClick={d.closeDrawer}>×</button></header>
    <div className="body">{note && <p className="muted" style={{ marginTop: 0 }}>{note}</p>}{rows}</div>
    <footer><button className="btn" onClick={d.closeDrawer}>Close</button></footer></>);
  const itemTable = (items: GovSummary['items']) => (
    <table><thead><tr><th>Item</th><th>Type</th><th>Workspace</th></tr></thead><tbody>
      {items.slice(0, 500).map((i) => <tr key={i.id}><td><b>{i.name}</b></td><td>{typeLabel(i.type)}</td>
        <td><a className="link" href={wsUrl(i.workspaceId)} target="_blank" rel="noreferrer">{wsName(data, i.workspaceId)}</a></td></tr>)}
    </tbody></table>);
  const modelTable = (models: GovSummary['models']) => (
    <table><thead><tr><th>Semantic model</th><th>Workspace</th><th>Last refresh</th><th>Owner</th></tr></thead><tbody>
      {models.map((m) => <tr key={m.id}><td><a className="link" href={m.webUrl || wsUrl(m.workspaceId)} target="_blank" rel="noreferrer">{m.name}</a>
        {m.lastError && <div className="muted" style={{ fontSize: 12 }}>{m.lastError}</div>}</td>
        <td>{wsName(data, m.workspaceId)}</td><td>{refreshBadge(m.lastStatus)}<div className="muted" style={{ fontSize: 12 }}>{when(m.lastRefresh)}</div></td><td>{m.owner || '—'}</td></tr>)}
    </tbody></table>);

  const adminData = adm?.key === attempt ? adm.data : null;
  const runs = runsRes?.key === attempt ? runsRes.data : null;
  const health = runs ? runHealth(runs.runs) : null;
  const reload = () => setAttempt((a) => a + 1);
  const openWs = (id: string) => d.openDrawer(<WorkspaceDrawer key={id} data={data} wsId={id} runs={runs?.runs ?? null}
    policy={policies.find((p) => p.workspaceId === id)} endorsed={adminData?.endorsed ?? []} isAdminView={!!adminData?.isAdmin} onChanged={() => setPolKey((k) => k + 1)} />);
  const failedRuns = runs ? runs.runs.filter((r) => runGroup(r.status) === 'failed') : [];
  const itemName = (id: string) => data.items.find((i) => i.id === id)?.name ?? id;
  const violations = policyViolations(data, policies);
  const actions: { n: number; text: string; why: string; open: () => void; tone: string }[] = [
    { n: violations.length, text: `${violations.length} item${violations.length === 1 ? ' is' : 's are'} not allowed by the workspace item policy`, why: 'Remove them or allow their type in the workspace policy.', tone: 'bad',
      open: () => document.getElementById('gov-cleanup')?.scrollIntoView({ behavior: 'smooth' }) },
    { n: failedRuns.length, text: `Fix ${failedRuns.length} pipeline${failedRuns.length === 1 ? '' : 's'}, notebook${failedRuns.length === 1 ? '' : 's'} or job${failedRuns.length === 1 ? '' : 's'} whose last run failed`, why: 'Downstream data is not being updated.', tone: 'bad',
      open: () => list('Last run failed', <table><thead><tr><th>Item</th><th>Workspace</th><th>Failure</th></tr></thead><tbody>
        {failedRuns.map((r) => <tr key={r.itemId}><td><b>{itemName(r.itemId)}</b><div className="muted" style={{ fontSize: 12 }}>{when(r.start)}</div></td>
          <td>{wsName(data, r.workspaceId)}</td><td className="muted" style={{ fontSize: 12.5 }}>{r.failure || '—'}</td></tr>)}</tbody></table>) },
    { n: ins.noDesc.length, text: `Add descriptions to ${ins.noDesc.length} item${ins.noDesc.length === 1 ? '' : 's'}`, why: 'Items without a description are hard to find and trust in the OneLake catalog.', tone: 'warn',
      open: () => list('Items without a description', itemTable(ins.noDesc), 'Open the workspace in Fabric, then the item\'s settings, to add a description.') },
    { n: ins.failed.length, text: `Fix ${ins.failed.length} failed semantic model refresh${ins.failed.length === 1 ? '' : 'es'}`, why: 'Reports on these models show old data.', tone: 'bad',
      open: () => list('Failed refreshes', modelTable(ins.failed)) },
    { n: ins.stale.length, text: `${ins.stale.length} semantic model${ins.stale.length === 1 ? ' was' : 's were'} not refreshed in ${STALE_DAYS} days`, why: 'Check whether they are still needed, or schedule a refresh.', tone: 'warn',
      open: () => list(`Not refreshed in ${STALE_DAYS} days`, modelTable(ins.stale)) },
    { n: dqOwned.filter((x) => x.last?.has_critical_failure).length, text: `${dqOwned.filter((x) => x.last?.has_critical_failure).length} of your datasets have critical rule failures`, why: 'Pipelines will not move these on until fixed.', tone: 'bad',
      open: () => d.go('overview') },
    { n: mineAssigned.length, text: `${mineAssigned.length} quarantined record${mineAssigned.length === 1 ? ' is' : 's are'} assigned to you`, why: 'Review them, mark them fixed or accept them.', tone: 'info',
      open: () => d.go('quarantine') },
    ...(adminData?.isAdmin ? [{ n: adminData.items - adminData.labeled, text: `Apply sensitivity labels to ${adminData.items - adminData.labeled} items (tenant)`, why: 'Unlabeled items are not covered by information protection.', tone: 'bad',
      open: () => list('Workspaces with the most unlabeled items', <table><thead><tr><th>Workspace</th><th>Items</th><th>Unlabeled</th></tr></thead><tbody>
        {adminData.unlabeledTop.map((w) => <tr key={w.workspace}><td>{w.workspace}</td><td>{w.items}</td><td>{w.unlabeled}</td></tr>)}</tbody></table>) }] : []),
  ].filter((a) => a.n > 0);

  const maxType = ins.types[0]?.n ?? 1;
  const wsRows = data.workspaces.filter((w) => !wsFilter || w.name.toLowerCase().includes(wsFilter.toLowerCase()));

  return (
    <div className="gov">
      <div className="toolbar">
        <span className="muted">Your data estate across {data.workspaces.length} workspace{data.workspaces.length === 1 ? '' : 's'}{data.truncated ? ' (first 300)' : ''} · read {when(data.generatedAt)}
          {data.tokenUser ? <> · as <b>{data.tokenUser}</b></> : null}</span>
        <span style={{ flex: 1 }} />
        <a className="btn sm" href={`${FABRIC_URL}/onelake/govern/insights/data-owner?experience=power-bi`} target="_blank" rel="noreferrer">Open OneLake catalog</a>
        <button className="btn sm" onClick={() => setAttempt((a) => a + 1)}>Refresh</button>
      </div>
      {!data.tokenIsUser && <div className="banner bad">The server read Fabric as the app, not as you ({data.tokenUser || 'app identity'}), so this may not be your own view.</div>}

      <div className="grid kpis" style={{ marginBottom: 16 }}>
        <Kpi lbl="Workspaces" val={data.workspaces.length} note={ROLE_ORDER.filter((r) => ins.roles[r]).map((r) => `${ins.roles[r]} ${r.toLowerCase()}`).join(' · ')} />
        <Kpi lbl="Items" val={data.items.length} note={`${ins.types.length} item types`} />
        <Kpi lbl="Semantic models you own" val={ins.mine.length} note={`${data.models.length} you can see`} />
        <Kpi lbl="Documented" val={`${ins.documented}%`} note={`${ins.noDesc.length} without description`} cls={ins.documented < 50 ? 'warn' : ''} />
        <Kpi lbl="Refresh failures" val={ins.failed.length} note={`${ins.stale.length} stale (> ${STALE_DAYS} days)`} cls={ins.failed.length ? 'crit' : ''} />
        <Kpi lbl="Last run failed" val={health ? health.failed : '…'} note={health ? `${health.ok} succeeded · ${health.never} never run` : 'reading run history'} cls={health?.failed ? 'crit' : ''} />
        <Kpi lbl="Your DQ datasets" val={dqOwned.length} note={`${mineAssigned.length} records assigned to you`} cls={mineAssigned.length ? 'info' : ''} />
      </div>

      <div className="grid gov2">
        <div className="card"><h3>Recommended actions</h3>
          {actions.length ? <ul className="gov-actions">{actions.map((a) => (
            <li key={a.text}><span className={`gov-dot ${a.tone}`} /><div style={{ flex: 1 }}><b>{a.text}</b><div className="muted" style={{ fontSize: 12.5 }}>{a.why}</div></div>
              <button className="btn sm" onClick={a.open}>View</button></li>))}</ul>
            : <p className="muted">Nothing to do: your items are documented, refreshes are healthy and nothing is assigned to you.</p>}
        </div>
        <div className="card"><h3>Items by type</h3>
          <div className="gov-bars">{ins.types.slice(0, 10).map((t) => (
            <div key={t.type} className="gov-bar"><span className="lbl">{typeLabel(t.type)}</span>
              <span className="track"><i style={{ width: `${Math.max(2, (t.n / maxType) * 100)}%` }} /></span><b>{t.n}</b></div>))}
            {ins.types.length > 10 && <div className="muted" style={{ fontSize: 12 }}>+ {ins.types.length - 10} more types</div>}
          </div>
        </div>
      </div>

      <EstateMap data={data} runs={runs?.runs ?? null} onOpen={openWs} />
      <RunsCard data={data} runs={runs} onOpen={openWs} />
      <CleanupCard data={data} runs={runs?.runs ?? null} policies={policies} onChanged={reload} />
      <TagsCard data={data} endorsed={adminData?.endorsed ?? []} isAdminView={!!adminData?.isAdmin} />

      <div className="card" style={{ padding: 0, marginTop: 16 }}>
        <div className="gov-cardhead"><h3>Workspaces</h3><input type="search" placeholder="Filter workspaces" value={wsFilter} onChange={(e) => setWsFilter(e.target.value)} aria-label="Filter workspaces" /></div>
        <table><thead><tr><th>Workspace</th><th>Your role</th><th>Items</th><th>Documented</th><th>License</th><th>Region</th></tr></thead><tbody>
          {wsRows.map((w) => <tr key={w.id}>
            <td><button className="link" onClick={() => openWs(w.id)}><b>{w.name}</b></button> <a className="muted" style={{ fontSize: 12 }} href={wsUrl(w.id)} target="_blank" rel="noreferrer">Fabric ↗</a>{w.error && <div className="muted" style={{ fontSize: 12 }}>Items not readable: {w.error}</div>}</td>
            <td><Badge cls={w.role === 'Admin' ? 'Passed' : w.role === 'Viewer' ? 'neutral' : 'Info'}>{w.role || '—'}</Badge></td>
            <td>{w.items}</td>
            <td>{w.items ? <span style={{ color: pct(w.items - w.noDescription, w.items) < 50 ? 'var(--warn)' : 'inherit' }}>{pct(w.items - w.noDescription, w.items)}%</span> : '—'}
              {w.noDescription > 0 && <span className="muted" style={{ fontSize: 12 }}> · {w.noDescription} missing</span>}</td>
            <td>{w.licensing || '—'}</td><td className="muted">{w.region || '—'}</td></tr>)}
          {!wsRows.length && <tr><td colSpan={6} className="empty">No workspaces match.</td></tr>}
        </tbody></table>
      </div>

      <div className="grid gov2" style={{ marginTop: 16 }}>
        <div className="card" style={{ padding: 0 }}>
          <div className="gov-cardhead"><h3>Semantic models</h3><span className="muted" style={{ fontSize: 12.5 }}>{data.models.length} · owner and last refresh</span></div>
          <div style={{ maxHeight: 420, overflow: 'auto' }}>
            <table><thead><tr><th>Model</th><th>Workspace</th><th>Last refresh</th><th>Owner</th></tr></thead><tbody>
              {[...data.models].sort((a, b) => Number(b.lastStatus === 'Failed') - Number(a.lastStatus === 'Failed') || a.name.localeCompare(b.name)).map((m) => <tr key={m.id}>
                <td><a className="link" href={m.webUrl || wsUrl(m.workspaceId)} target="_blank" rel="noreferrer">{m.name}</a></td>
                <td className="muted" style={{ maxWidth: 170, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={wsName(data, m.workspaceId)}>{wsName(data, m.workspaceId)}</td>
                <td>{m.refreshable ? <>{refreshBadge(m.lastStatus)}<div className="muted" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{when(m.lastRefresh)}</div></> : <span className="muted">Not refreshable</span>}</td>
                <td title={m.owner}>{m.owner === me ? <Badge cls="Passed">You</Badge> : <span className="muted" style={{ whiteSpace: 'nowrap' }}>{m.owner ? m.owner.split('@')[0] : '—'}</span>}</td></tr>)}
              {!data.models.length && <tr><td colSpan={4} className="empty">No semantic models in your workspaces.</td></tr>}
            </tbody></table>
          </div>
        </div>
        <div className="card" style={{ padding: 0 }}>
          <div className="gov-cardhead"><h3>Data quality you own</h3><span className="muted" style={{ fontSize: 12.5 }}>datasets where you are data owner or engineer</span></div>
          <table><thead><tr><th>Dataset</th><th>Your role</th><th>DQ score</th><th>Status</th><th>Open records</th></tr></thead><tbody>
            {dqOwned.map((x) => <tr key={x.ds.dataset_id} className="click" onClick={() => d.go('results')}>
              <td><b>{x.ds.dataset_id}</b></td><td>{x.roles.join(', ')}</td>
              <td><b style={{ color: scoreColor(x.last?.dq_score ?? null) }}>{fmt(x.last?.dq_score ?? null, 2)}</b></td>
              <td><StatusBadge s={x.last?.status ?? 'Not run'} /></td><td>{x.open.toLocaleString()}</td></tr>)}
            {!dqOwned.length && <tr><td colSpan={5} className="empty">You are not data owner or engineer of any monitored dataset. Set contacts under Datasets → Edit.</td></tr>}
          </tbody></table>
        </div>
      </div>

      <TenantCard adm={adm?.key === attempt ? adm : null} />
      <TenantSettingsCard />
    </div>
  );
}

function refreshBadge(s: string) {
  if (!s) return <span className="muted">No refresh yet</span>;
  return <Badge cls={s === 'Completed' ? 'Passed' : s === 'Failed' ? 'Failed' : 'neutral'}>{s === 'Unknown' ? 'In progress' : s}</Badge>;
}
function Kpi({ lbl, val, note, cls = '' }: { lbl: string; val: ReactNode; note: string; cls?: string }) {
  return <div className={`card kpi ${cls}`}><div className="lbl">{lbl}</div><div className="val">{val}</div><div className="note">{note}</div></div>;
}

/** The tenant-wide view: only Fabric administrators get it (the server tries the admin APIs with the user's permissions). */
function TenantCard({ adm }: { adm: { data: GovAdmin | null; err: string } | null }) {
  const a = adm?.data;
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h3>Tenant overview <span className="muted" style={{ fontWeight: 400, fontSize: 12.5 }}>· Fabric administrators</span></h3>
      {!adm && <p className="muted">Checking for Fabric administrator access… (an admin scan of all workspaces can take a minute)</p>}
      {adm?.err && <p className="muted">The tenant view could not be read: {adm.err}</p>}
      {a && !a.isAdmin && <p className="muted" style={{ margin: 0 }}>{a.reason} Sensitivity labels, endorsement, domains and all workspaces are shown here when a Fabric administrator opens this page.</p>}
      {a?.isAdmin && <>
        {a.reason && <div className="banner">{a.reason}</div>}
        <div className="grid kpis" style={{ marginBottom: 14 }}>
          <Kpi lbl="Workspaces" val={a.workspacesTotal} note={`${a.workspacesScanned} scanned`} />
          <Kpi lbl="Items" val={a.items.toLocaleString()} note={`${a.byType.length} types`} />
          <Kpi lbl="Sensitivity labels" val={`${pct(a.labeled, a.items)}%`} note={`${(a.items - a.labeled).toLocaleString()} unlabeled`} cls={pct(a.labeled, a.items) < 80 ? 'warn' : ''} />
          <Kpi lbl="Endorsed" val={(a.certified + a.promoted).toLocaleString()} note={`${a.certified} certified · ${a.promoted} promoted`} />
          <Kpi lbl="Documented" val={`${pct(a.withDescription, a.items)}%`} note="items with a description" />
          <Kpi lbl="Domains" val={a.domains.length} note={a.domains.slice(0, 3).map((x) => x.name).join(', ') || 'none'} />
        </div>
        <table><thead><tr><th>Item type</th><th>Items</th><th>Labeled</th><th>Endorsed</th></tr></thead><tbody>
          {a.byType.slice(0, 15).map((t) => <tr key={t.type}><td>{typeLabel(t.type)}</td><td>{t.items}</td><td>{pct(t.labeled, t.items)}%</td><td>{t.endorsed}</td></tr>)}
        </tbody></table>
      </>}
    </div>
  );
}
