import { useMemo } from 'react';
import { ErrorCard, Loading, Badge, Ring, Spark, StatusBadge, fmt, scoreColor, ago } from './ui';
import { useDq, weightOf } from './store';

const DIMS = ['Completeness', 'Uniqueness', 'Validity', 'Referential integrity', 'Consistency', 'Timeliness', 'Volume', 'Schema', 'Business rule', 'Reconciliation'];

export function Overview({ onOpenResults, onOpenRule }: { onOpenResults: (id: string) => void; onOpenRule: (dsId: string, ruleId: string) => void }) {
  const d = useDq();
  const active = d.datasets.filter((x) => x.is_active);
  const evs = useMemo(() => active.map((ds) => ({ ds, e: d.evalDs(ds.dataset_id) })), [active, d]);

  if (d.loading && !d.datasets.length) return <Loading what="datasets and scores" />;
  if (d.error) return <ErrorCard error={d.error} onRetry={() => void d.reload()} />;

  let tw = 0, ts = 0;
  evs.forEach(({ e }) => e.ev.forEach((x) => { tw += weightOf(x.r.severity); ts += weightOf(x.r.severity) * x.pass_pct; }));
  const overall = tw ? ts / tw : null;
  const crit = evs.reduce((a, x) => a + x.e.crit.length, 0);
  const failingRules = evs.reduce((a, x) => a + x.e.crit.length + x.e.warn.length, 0);
  const rulesN = d.rules.filter((r) => r.is_active).length;
  const qOpen = d.qcounts.reduce((a, b) => a + b.n, 0);
  const blocked = evs.filter((x) => x.e.status === 'Failed').map((x) => x.ds.dataset_id);

  const top = evs
    .flatMap((x) => [...x.e.crit, ...x.e.warn].map((f) => ({ f, ds: x.ds.dataset_id })))
    .sort((a, b) => weightOf(b.f.r.severity) - weightOf(a.f.r.severity) || a.f.pass_pct - b.f.pass_pct)
    .slice(0, 6);

  const dm = new Map<string, { tw: number; ts: number; n: number; fail: number }>();
  evs.forEach(({ e }) => e.ev.forEach((x) => {
    const k = x.r.dimension || 'Other';
    const m = dm.get(k) ?? { tw: 0, ts: 0, n: 0, fail: 0 };
    m.tw += weightOf(x.r.severity); m.ts += weightOf(x.r.severity) * x.pass_pct; m.n++; if (!x.passed) m.fail++;
    dm.set(k, m);
  }));
  const dims = [...DIMS, ...[...dm.keys()].filter((k) => !DIMS.includes(k))].filter((k) => dm.has(k)).map((k) => {
    const m = dm.get(k)!;
    return { dim: k, score: m.ts / m.tw, n: m.n, fail: m.fail };
  });

  return (
    <>
      {blocked.length ? (
        <div className="banner bad"><b>Next step blocked:</b> {blocked.length} of {evs.length} datasets have Critical rule failures ({blocked.join(', ')}). Pipelines will not load these into Gold until fixed.</div>
      ) : (
        <div className="banner">All datasets clear of Critical failures. Pipelines can move on to the next step.</div>
      )}
      <div className="grid g5">
        <div className="card kpi"><div className="lbl">Overall DQ score</div><div className="val" style={{ color: scoreColor(overall) }}>{fmt(overall)}%</div><div className="note">Weighted by rule severity</div></div>
        <div className="card kpi"><div className="lbl">Datasets monitored</div><div className="val">{evs.length}</div><div className="note">{d.datasets.length - evs.length ? `${d.datasets.length - evs.length} retired` : 'all active'}</div></div>
        <div className="card kpi"><div className="lbl">Active rules</div><div className="val">{rulesN}</div><div className="note">{failingRules} failing</div></div>
        <div className="card kpi"><div className="lbl">Critical failures</div><div className="val" style={{ color: crit ? 'var(--bad)' : 'var(--good)' }}>{crit}</div><div className="note">of {failingRules} failing rules · block the next step</div></div>
        <div className="card kpi"><div className="lbl">Records in quarantine</div><div className="val">{qOpen.toLocaleString()}</div><div className="note">Awaiting remediation</div></div>
      </div>
      <h3 style={{ margin: '22px 0 10px', fontSize: 15 }}>Datasets</h3>
      <div className="grid g3">
        {evs.map(({ ds, e }) => (
          <div key={ds.dataset_id} className="card dscard" role="button" tabIndex={0} onClick={() => onOpenResults(ds.dataset_id)} onKeyDown={(k) => k.key === 'Enter' && onOpenResults(ds.dataset_id)}>
            <div className="dshead">
              <div><div className="dsname">{ds.table_name}</div><div className="sub">{ds.lakehouse} · {ds.layer || '—'}</div></div>
              <StatusBadge s={e.status} />
            </div>
            <div className="dsrow">
              <Ring score={e.score} />
              <div className="facts">
                <span>Rules</span><b>{e.rulesTotal} active · {e.crit.length + e.warn.length} failing</b>
                <span>Critical</span><b style={{ color: e.crit.length ? 'var(--bad)' : 'inherit' }}>{e.crit.length} failed</b>
                <span>Last run</span><b>{ago(e.latest?.run_date)}</b>
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginTop: 10 }}>
              <span className="sub">14-day trend</span><Spark values={d.history(ds.dataset_id)} />
            </div>
          </div>
        ))}
      </div>
      <div className="grid g2" style={{ marginTop: 16 }}>
        <div className="card"><h3>Top issues</h3>
          <table><thead><tr><th>Rule</th><th>Dataset</th><th>Dimension</th><th>Severity</th><th>Pass %</th><th>Failed</th></tr></thead>
            <tbody>
              {top.map(({ f, ds }) => (
                <tr key={`${ds}-${f.r.rule_id}`} className="click" onClick={() => onOpenRule(ds, f.r.rule_id)}>
                  <td><b>{f.r.rule_id}</b> <span className="muted">{f.r.description}</span></td><td>{ds}</td><td>{f.r.dimension}</td>
                  <td><Badge cls={f.r.severity}>{f.r.severity}</Badge></td><td>{fmt(f.pass_pct, 2)}%</td>
                  <td>{f.table ? f.detail : `${f.res.records_failed.toLocaleString()} rows`}</td>
                </tr>
              ))}
              {!top.length && <tr><td colSpan={6} className="empty">No failing rules 🎉</td></tr>}
            </tbody></table>
        </div>
        <div className="card"><h3>Score by DQ dimension</h3>
          {dims.map((x) => (
            <div key={x.dim} style={{ marginBottom: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 3 }}>
                <span>{x.dim} <span className="muted">· {x.n} rule{x.n > 1 ? 's' : ''}{x.fail ? `, ${x.fail} failing` : ''}</span></span>
                <b style={{ color: scoreColor(x.score) }}>{fmt(x.score)}%</b>
              </div>
              <div className="bar"><i style={{ width: `${x.score}%`, background: scoreColor(x.score) }} /></div>
            </div>
          ))}
          <div className="legend" style={{ marginTop: 8 }}>
            <span><i className="dot" style={{ background: 'var(--good)' }} />≥ 98% good</span>
            <span><i className="dot" style={{ background: 'var(--warn)' }} />90–98% attention</span>
            <span><i className="dot" style={{ background: 'var(--bad)' }} />&lt; 90% poor</span>
          </div>
        </div>
      </div>
    </>
  );
}
