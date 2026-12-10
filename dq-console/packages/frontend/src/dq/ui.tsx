import type { ReactNode } from 'react';

export const W: Record<string, number> = { Critical: 3, Warning: 2, Info: 1 };
// table-level checks in the engine (nb_dq_lib TABLE_CHECKS): pass/fail, no row-level quarantine
export const TABLE_TYPES = ['freshness', 'row_count_min', 'volume_change', 'schema_drift', 'recon_count', 'recon_sum', 'anomaly_zscore'];
export const fmt = (n: number | null | undefined, d = 1) => (n === null || n === undefined || Number.isNaN(n) ? '—' : Number(n).toFixed(d));
export const scoreColor = (s: number | null | undefined) =>
  s === null || s === undefined ? 'var(--ink3)' : s >= 98 ? 'var(--good)' : s >= 90 ? 'var(--warn)' : 'var(--bad)';

export function ago(d: string | Date | null | undefined): string {
  if (!d) return '—';
  const t = d instanceof Date ? d.getTime() : Date.parse(`${d}T09:00:00`);
  const m = Math.round((Date.now() - t) / 60000);
  return m < 60 ? `${Math.max(m, 0)} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
}

export function Badge({ cls, children }: { cls: string; children?: ReactNode }) {
  return <span className={`badge b-${cls}`}>{children ?? cls}</span>;
}
export function StatusBadge({ s }: { s: string }) {
  if (!s || s === 'Not run') return <span className="badge b-neutral">Not run</span>;
  const ic = s === 'Passed' ? '✓' : s === 'Failed' ? '✕' : '!';
  return <span className={`badge b-${s}`}>{ic} {s}</span>;
}

export function Ring({ score, size = 64 }: { score: number | null; size?: number }) {
  const r = size / 2 - 6, c = 2 * Math.PI * r, off = c * (1 - (score ?? 0) / 100);
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`DQ score ${fmt(score)}`}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#eee" strokeWidth={7} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={scoreColor(score)} strokeWidth={7} strokeLinecap="round"
        strokeDasharray={c} strokeDashoffset={off} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      <text x="50%" y="50%" textAnchor="middle" dominantBaseline="central" fontSize={size > 70 ? 17 : 14} fontWeight={600} fill="#242424">{fmt(score)}</text>
    </svg>
  );
}

export function Spark({ values, w = 150, h = 36 }: { values: number[]; w?: number; h?: number }) {
  if (values.length < 2) return <span className="muted" style={{ fontSize: 12 }}>No history yet</span>;
  const lo = Math.min(...values, 90), hi = 100;
  const X = (i: number) => 2 + (i * (w - 4)) / (values.length - 1);
  const Y = (v: number) => h - 3 - ((v - lo) / (hi - lo || 1)) * (h - 6);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(v).toFixed(1)}`).join('');
  const last = values[values.length - 1];
  return (
    <svg width={w} height={h} role="img" aria-label="14-day score trend">
      <path d={d} fill="none" stroke={scoreColor(last)} strokeWidth={1.75} />
      <circle cx={X(values.length - 1)} cy={Y(last)} r={3} fill={scoreColor(last)} />
    </svg>
  );
}

export function PassBar({ pct, th }: { pct: number; th: number }) {
  const col = pct >= th ? 'var(--good)' : 'var(--bad)';
  const map = (v: number) => Math.max(0, Math.min(100, ((v - 98) / 2) * 100));
  return (
    <div className="bar" title={`Pass ${fmt(pct, 2)}% · threshold ${th}% (axis 98–100%)`}>
      <i style={{ width: `${map(pct)}%`, background: col }} />
      <span className="th" style={{ left: `calc(${map(th)}% - 1px)` }} />
    </div>
  );
}

const ic = (d: ReactNode, sw = 1.8) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={sw}>{d}</svg>;
export const ICONS: Record<string, ReactNode> = {
  overview: ic(<><rect x="3" y="3" width="7" height="9" rx="1.5" /><rect x="14" y="3" width="7" height="5" rx="1.5" /><rect x="14" y="12" width="7" height="9" rx="1.5" /><rect x="3" y="16" width="7" height="5" rx="1.5" /></>),
  datasets: ic(<><ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5" /><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" /></>),
  rules: ic(<><path d="M9 6h11M9 12h11M9 18h11" /><path d="M3.5 6l1.2 1.2L7 5M3.5 12l1.2 1.2L7 11M3.5 18l1.2 1.2L7 17" /></>),
  run: ic(<><circle cx="12" cy="12" r="9" /><path d="M10 8.5v7l5.5-3.5z" fill="currentColor" /></>),
  results: ic(<path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />),
  quarantine: ic(<><path d="M12 3l9 16H3z" /><path d="M12 10v4M12 17v.5" /></>),
  audit: ic(<><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M9 3.5V5h6V3.5" /><path d="M8.5 10h7M8.5 13.5h7M8.5 17h4" /></>),
  governance: ic(<><path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6z" /><path d="M9 12.5l2 2 4-4.5" /></>),
  custom: ic(<><path d="M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16" /></>),
  lineage: ic(<><circle cx="5" cy="6" r="2.5" /><circle cx="5" cy="18" r="2.5" /><circle cx="19" cy="12" r="2.5" /><path d="M7.5 6c5 0 4 6 9 6M7.5 18c5 0 4-6 9-6" /></>),
  plus: ic(<path d="M12 5v14M5 12h14" />, 2),
  play: <svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5v14l12-7z" /></svg>,
  refresh: ic(<path d="M20 11a8 8 0 10-2.3 5.7M20 4v7h-7" />, 2),
  report: ic(<><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 16v-3M12 16V9M16 16v-5" /></>, 2),
};

export function Loading({ what }: { what: string }) {
  return <div className="card empty" role="status">Loading {what}…</div>;
}
export function ErrorCard({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div className="card" role="alert" style={{ borderColor: 'var(--bad)' }}>
      <h3 style={{ color: 'var(--bad)' }}>Could not load data</h3>
      <p style={{ wordBreak: 'break-word' }}>{error}</p>
      <p className="muted" style={{ fontSize: 12 }}>
        Every signed-in user needs Build permission on DQ Model. Ask the model owner to grant it, then retry.
      </p>
      {onRetry && <button className="btn" onClick={onRetry}>Retry</button>}
    </div>
  );
}
