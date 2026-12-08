// The check run started from the Run page, kept OUTSIDE the page: switching to another tab and back shows the same live
// output, progress and "Running…" state, and the run itself (polling the Fabric job) carries on while the page is closed.
import { useSyncExternalStore } from 'react';
import { runChecks } from './api';

export type RunState = { busy: boolean; log: string[]; progress: number };
let state: RunState = { busy: false, log: [], progress: 0 };
const subs = new Set<() => void>();
const set = (next: Partial<RunState> | ((s: RunState) => Partial<RunState>)) => {
  state = { ...state, ...(typeof next === 'function' ? next(state) : next) };
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useRunState = () => useSyncExternalStore(subscribe, () => state);

const stamp = (m: string) => `${new Date().toLocaleTimeString('en-GB')}  ${m}`;
const add = (m: string) => set((s) => ({ log: [...s.log, stamp(m)] }));
/** replaces the last line: the running stage keeps ONE line whose time and elapsed clock move on every status check */
const update = (m: string) => set((s) => ({ log: s.log.length ? [...s.log.slice(0, -1), stamp(m)] : [stamp(m)] }));

/** Runs the checks of the given datasets in one job and writes the live output to the shared run state. */
export async function startRun(ids: string[], title: string, loadDate: string, reload: () => Promise<void>) {
  if (state.busy || !ids.length) return;
  set({ busy: true, log: [], progress: 3 });
  const t0 = Date.now();
  try {
    add(`${title}: ${ids.length} dataset${ids.length === 1 ? '' : 's'} (${ids.join(', ')})${loadDate ? `, load date ${loadDate}` : ''}, in one run…`);
    add('Applies saved changes to the DQ tables, checks the datasets, then refreshes the scores.');
    let last = '';
    const j = await runChecks(ids, loadDate, (s) => {
      const st = s.split(' · ')[0];
      if (st !== last) { last = st; add(`nb_dq_run_selected: ${s}`); } else update(`nb_dq_run_selected: ${s}`);
      // a typical run takes 1-3 minutes: the bar moves with the time, never past 95% before the job ends
      set({ progress: Math.min(95, 3 + ((Date.now() - t0) / 1000) * 0.8) });
    });
    const took = Math.round((Date.now() - t0) / 1000);
    add(j.status === 'Completed'
      ? `Done in ${Math.floor(took / 60)}:${String(took % 60).padStart(2, '0')}: ${ids.length} dataset${ids.length === 1 ? '' : 's'} checked and the scores refreshed.`
      : `nb_dq_run_selected ${j.status}${j.failureMessage ? ` — ${j.failureMessage}` : ''}`);
    set({ progress: 100 });
    add('Loading the new results…');
    await new Promise((r) => setTimeout(r, 6000)); // let the DQ Model pick up the new results
    await reload();
    update('The new results are shown (Last run, Status, Overview and Results).');
  } catch (e) { add(`Error: ${(e as Error).message}`); }
  set({ busy: false });
}
