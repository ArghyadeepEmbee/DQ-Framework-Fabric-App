import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import './dq.css';
import './dq-overrides.css';
import './standard-fabric.css'; // the Standard look (Fabric style); scoped to html[data-dq-theme="standard"]
import { ThemeSwitcher } from './ThemeSwitcher'; // theme picker (top right): restyles only, per viewer
import { REPORT_URL, runItem } from './api';
import { Overview } from './Overview';
import { ICONS, ago } from './ui';
import { StoreProvider, useDqData } from './store';
import { ResultsView } from './Results';
import { RulesView } from './Rules';
import { DatasetsView } from './Datasets';
import { QuarantineView } from './Quarantine';
import { RunView } from './Run';
import { AuditView } from './Audit';
import { AppSettingsPanel } from './AppSettings';
import { GovernanceView } from './Governance';

const VIEWS: [string, string][] = [['overview', 'Overview'], ['datasets', 'Datasets'], ['rules', 'Rules'], ['run', 'Run & schedule'], ['results', 'Results'], ['quarantine', 'Quarantine'], ['audit', 'Audit log'], ['governance', 'Governance']];

export const act = (name: string, detail?: unknown) => window.dispatchEvent(new CustomEvent('dq-act', { detail: { name, detail } }));

export function DqApp() {
  const data = useDqData();
  const [view, setView] = useState(() => (VIEWS.find(([k]) => `#${k}` === window.location.hash)?.[0] ?? 'overview'));
  const [drawer, setDrawer] = useState<ReactNode | null>(null);
  const [toastMsg, setToastMsg] = useState('');
  const toastTimer = useRef<number | undefined>(undefined);
  const [resultsDs, setResultsDs] = useState('');
  const [rulesDs, setRulesDs] = useState('ALL');
  const [selRule, setSelRule] = useState('');

  const go = useCallback((v: string) => {
    setView(v);
    history.replaceState(null, '', `#${v}`);
    window.scrollTo(0, 0);
  }, []);
  const toast = useCallback((m: string, ms = 3200) => {
    setToastMsg(m);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastMsg(''), ms);
  }, []);
  const openDrawer = useCallback((n: ReactNode) => setDrawer(n), []);
  const closeDrawer = useCallback(() => setDrawer(null), []);

  useEffect(() => { document.title = 'DQ Console'; }, []);

  const store = useMemo(() => ({ ...data, toast, openDrawer, closeDrawer, go }), [data, toast, openDrawer, closeDrawer, go]);

  // ribbon actions that are the same everywhere
  useEffect(() => {
    const h = async (ev: Event) => {
      const { name } = (ev as CustomEvent).detail as { name: string };
      if (name === 'pbi') window.open(REPORT_URL, '_blank', 'noopener');
      if (name === 'runall') go('run');
    };
    window.addEventListener('dq-act', h);
    return () => window.removeEventListener('dq-act', h);
  }, [go]);
  void runItem;

  const last = data.scores.length ? data.scores[0].run_date : '';
  const ribbon: Record<string, ReactNode> = {
    overview: <>
      <button className="btn pri" onClick={() => act('runall')}>{ICONS.play} Run all checks</button>
      <button className="btn" onClick={() => { go('datasets'); setTimeout(() => act('onboard'), 50); }}>{ICONS.plus} Onboard dataset</button>
      <button className="btn" onClick={() => act('pbi')}>{ICONS.report} Open Power BI report</button></>,
    datasets: <>
      <button className="btn pri" onClick={() => act('onboard')}>{ICONS.plus} Onboard dataset</button>
      <button className="btn" onClick={() => act('runall')}>{ICONS.play} Run all checks</button></>,
    rules: <>
      <button className="btn pri" onClick={() => act('newrule')}>{ICONS.plus} New rule</button>
      <button className="btn" onClick={() => act('runall')}>{ICONS.play} Run all checks</button></>,
    run: null, // the two run buttons live on the page itself
    results: <>
      <button className="btn pri" onClick={() => act('rundsres')}>{ICONS.play} Re-run this dataset</button>
      <button className="btn" onClick={() => act('pbi')}>{ICONS.report} Open Power BI report</button></>,
    quarantine: <button className="btn pri" onClick={() => act('reprocess')}>{ICONS.refresh} Reprocess fixed records</button>,
  };

  const openResults = (id: string) => { setResultsDs(id); go('results'); };
  const openRule = (dsId: string, ruleId: string) => { setResultsDs(dsId); setSelRule(ruleId); go('results'); };

  return (
    <StoreProvider value={store}>
      <div className="app">
        <nav className="rail" aria-label="Sections">
          {VIEWS.map(([k, l]) => (
            <button key={k} className={view === k ? 'on' : ''} onClick={() => go(k)} title={l}>{ICONS[k]}<span>{l.split(' ')[0]}</span></button>
          ))}
        </nav>
        <main className="main">
          <div className="itemhead">
            <div className="row">
              <div className="itemicon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 2l8 4v6c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10V6z" /><path d="M8.5 12l2.5 2.5 4.5-5" /></svg></div>
              <div>
                <h1>DQ Console</h1>
                <div className="meta">Data Quality · Workspace <b>DQ-Dev</b> · Lakehouse <b>lh_dq</b> · Last run {last ? ago(last) : '—'}</div>
              </div>
              <ThemeSwitcher />
              <button className="gear" title="Settings" aria-label="Settings" onClick={() => openDrawer(<AppSettingsPanel />)}>
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                </svg>
              </button>
            </div>
            <div className="tabs">
              {VIEWS.map(([k, l]) => <button key={k} className={view === k ? 'on' : ''} onClick={() => go(k)}>{l}</button>)}
            </div>
          </div>
          <div className="ribbon">{ribbon[view]}</div>
          <div className="content">
            {view === 'overview' && <Overview onOpenResults={openResults} onOpenRule={openRule} />}
            {view === 'datasets' && <DatasetsView onOpenResults={openResults} />}
            {view === 'rules' && <RulesView dsFilter={rulesDs} setDsFilter={setRulesDs} />}
            {view === 'run' && <RunView />}
            {view === 'results' && <ResultsView dsId={resultsDs} setDsId={setResultsDs} selRule={selRule} setSelRule={setSelRule} onOpenQuarantine={() => go('quarantine')} />}
            {view === 'quarantine' && <QuarantineView />}
            {view === 'audit' && <AuditView />}
            {view === 'governance' && <GovernanceView />}
          </div>
        </main>
      </div>
      <div className={`scrim ${drawer ? 'on' : ''}`} onClick={closeDrawer} />
      <aside className={`drawer ${drawer ? 'on' : ''}`} aria-hidden={!drawer}>{drawer}</aside>
      <div className={`toast ${toastMsg ? 'on' : ''}`} role="status">{toastMsg}</div>
    </StoreProvider>
  );
}

