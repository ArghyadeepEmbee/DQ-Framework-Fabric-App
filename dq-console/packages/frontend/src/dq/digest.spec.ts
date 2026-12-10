import { describe, expect, it } from 'vitest';
import { buildDigest } from './digest';
import type { Anomaly } from './trends';

const DS = [{ dataset_id: 'a', owner_email: 'old@x.in' }, { dataset_id: 'b', owner_email: '' }, { dataset_id: 'c', owner_email: 'c@x.in' }, { dataset_id: 'n', owner_email: 'n@x.in' }];
const SET = [{ datasetId: 'a', dataOwner: 'Owner@X.in', dataEngineer1: 'eng@x.in', dataEngineer2: '' }, { datasetId: 'b', dataOwner: 'owner@x.in', dataEngineer1: '', dataEngineer2: 'owner@x.in' }];
const EV: Record<string, { score: number | null; status: string; failing: number; critical: number }> = {
  a: { score: 97, status: 'Failed', failing: 2, critical: 1 }, b: { score: 99, status: 'Passed', failing: 0, critical: 0 },
  c: { score: 100, status: 'Passed', failing: 0, critical: 0 }, n: { score: null, status: 'Not run', failing: 3, critical: 0 },
};
const drop = { title: 'Score dropped 3 points' } as Anomaly;

describe('owner digest', () => {
  const g = buildDigest(DS, SET, (id) => EV[id], (id) => (id === 'b' ? [drop] : []));
  it('sends each person only their datasets that need attention', () => {
    expect(g.map((x) => [x.email, x.items.map((i) => i.dataset_id)])).toEqual([['eng@x.in', ['a']], ['owner@x.in', ['a', 'b']]]);
  });
  it('puts Critical first and carries the unusual changes', () => {
    const o = g.find((x) => x.email === 'owner@x.in')!;
    expect(o.items[0].dataset_id).toBe('a');
    expect(o.items[1].notes).toEqual(['Score dropped 3 points']);
  });
  it('skips passing datasets and datasets never checked', () => {
    expect(g.some((x) => x.email === 'c@x.in' || x.email === 'n@x.in')).toBe(false);
  });
  it('falls back to the dataset owner when no contacts are set', () => {
    const h = buildDigest([{ dataset_id: 'a', owner_email: 'old@x.in' }], [], (id) => EV[id], () => []);
    expect(h.map((x) => x.email)).toEqual(['old@x.in']);
  });
});
