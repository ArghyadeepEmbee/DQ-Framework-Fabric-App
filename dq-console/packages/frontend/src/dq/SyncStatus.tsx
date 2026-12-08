import { useDq } from './store';

/**
 * Where the saved changes are: they apply in the app at once; the DQ tables (used by the checks and the Power BI report)
 * get them at the start and end of the next check run. Shown instead of the old "Apply edits now" button.
 */
export function SyncStatus({ only }: { only?: 'rules' | 'datasets' | 'statuses' }) {
  const d = useDq();
  const s = d.sync;
  const parts = [
    (!only || only === 'datasets') && s.datasets ? `${s.datasets} dataset change${s.datasets === 1 ? '' : 's'}` : '',
    (!only || only === 'datasets') && s.deletes ? `${s.deletes} delete${s.deletes === 1 ? '' : 's'}` : '',
    (!only || only === 'rules') && s.rules ? `${s.rules} rule change${s.rules === 1 ? '' : 's'}` : '',
    (!only || only === 'statuses') && s.statuses ? `${s.statuses} status change${s.statuses === 1 ? '' : 's'}` : '',
  ].filter(Boolean);
  if (!parts.length) {
    return <span className="sync-pill ok" title="Every saved change is also in the DQ tables.">✓ In sync</span>;
  }
  const when = s.jobRunning
    ? 'a check run is in progress; they are applied when it finishes'
    : 'they are applied to the DQ tables at the start of the next check run';
  return (
    <span className="sync-pill wait" role="status" title={`Saved and active in the app. In the DQ tables (checks and the Power BI report) ${when}.`}>
      ⟳ {parts.join(' · ')} waiting for sync{s.jobRunning ? ' · run in progress' : ''}
    </span>
  );
}
