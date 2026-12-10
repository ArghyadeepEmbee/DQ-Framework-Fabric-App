import { useMemo } from 'react';
import { allAnomalies, baseline, datasetSeries, nowMs, type Anomaly, type Point } from './trends';
import { useDq } from './store';
import { scoreColor } from './ui';

/** Score of a dataset over its recent runs, with the normal range (earlier runs) shaded. Hover a point for its time and score. */
export function ScoreTrend({ points, w = 560, h = 170 }: { points: Point[]; w?: number; h?: number }) {
  if (points.length < 2) return <div className="muted" style={{ fontSize: 13 }}>Not enough runs yet for a trend (needs at least two).</div>;
  const L = 36, R = 10, T = 10, B = 22;
  const scores = points.map((p) => p.score);
  const lo = Math.max(0, Math.floor(Math.min(...scores, 99) - 2)), hi = 100;
  const X = (i: number) => L + (i * (w - L - R)) / (points.length - 1);
  const Y = (v: number) => T + (1 - (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo || 1)) * (h - T - B);
  const prior = scores.slice(0, -1).slice(-14);
  const band = prior.length >= 3 ? baseline(prior) : null;
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(p.score).toFixed(1)}`).join('');
  const fmtT = (t: number) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const ticks = [lo, Math.round((lo + hi) / 2), hi];
  const last = points[points.length - 1];
  return (
    <svg className="trend" width="100%" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Score over the last ${points.length} runs`}>
      {ticks.map((t) => <g key={t}><line x1={L} x2={w - R} y1={Y(t)} y2={Y(t)} className="trend-grid" /><text x={L - 6} y={Y(t) + 4} textAnchor="end" className="trend-lab">{t}</text></g>)}
      {band && <rect x={L} width={w - L - R} y={Y(Math.min(hi, band.mean + band.band))} height={Math.max(2, Y(Math.max(lo, band.mean - band.band)) - Y(Math.min(hi, band.mean + band.band)))} className="trend-band"><title>Usual range of the earlier runs: {(band.mean - band.band).toFixed(1)} to {Math.min(100, band.mean + band.band).toFixed(1)}</title></rect>}
      <path d={path} fill="none" stroke="var(--brand)" strokeWidth={2} />
      {points.map((p, i) => <circle key={p.t} cx={X(i)} cy={Y(p.score)} r={i === points.length - 1 ? 4.5 : 3} fill={p.status === 'Failed' ? 'var(--bad)' : i === points.length - 1 ? scoreColor(last.score) : 'var(--brand)'} stroke="var(--card, #fff)" strokeWidth={1.5}>
        <title>{fmtT(p.t)} · score {p.score.toFixed(2)} · {p.status}{p.failed ? ` · ${p.failed} rule(s) failing` : ''}</title></circle>)}
      <text x={L} y={h - 5} className="trend-lab">{fmtT(points[0].t)}</text>
      <text x={w - R} y={h - 5} textAnchor="end" className="trend-lab">{fmtT(last.t)}</text>
    </svg>
  );
}

/** Datasets whose score moved in an unusual way (drop below the normal range, slide, new Critical failure, no recent check). */
export function AnomalyCard({ onOpen, limit = 6, ids }: { onOpen: (datasetId: string) => void; limit?: number; ids?: string[] }) {
  const d = useDq();
  const active = useMemo(() => ids ?? d.datasets.filter((x) => x.is_active).map((x) => x.dataset_id), [d.datasets, ids]);
  const list = useMemo<Anomaly[]>(() => allAnomalies(d.runs, active, nowMs()), [d.runs, active]);
  return (
    <div className="card">
      <h3>Unusual changes <span className="muted" style={{ fontSize: 12, fontWeight: 400 }}>· compared with each dataset's own normal range</span></h3>
      {!list.length ? <div className="muted" style={{ padding: '4px 0 2px' }}>✓ Nothing unusual: every dataset is within its normal range and was checked recently.</div> : (
        <div className="anom-list">
          {list.slice(0, limit).map((a) => (
            <button key={`${a.dataset_id}|${a.kind}`} className={`anom ${a.level}`} onClick={() => onOpen(a.dataset_id)}>
              <span className="anom-ic" aria-hidden>{a.kind === 'stale' ? '⏱' : a.kind === 'critical' ? '⛔' : '▼'}</span>
              <span className="anom-t"><b>{a.dataset_id}</b> · {a.title}<span className="muted">{a.detail}</span></span>
            </button>
          ))}
          {list.length > limit && <div className="muted" style={{ fontSize: 12 }}>and {list.length - limit} more</div>}
        </div>
      )}
    </div>
  );
}

export { datasetSeries };
