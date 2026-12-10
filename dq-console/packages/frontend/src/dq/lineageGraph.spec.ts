import { describe, expect, it } from 'vitest';
import { NODE_W, buildEdges, chainOf, layout, problemOrigin } from './lineageGraph';

const LAYER: Record<string, string> = { b: 'Bronze', s: 'Silver', g: 'Gold', x: 'Bronze', y: 'Gold' };
const IDS = ['g', 's', 'b', 'x'];
const SET = [{ datasetId: 's', previousStage: 'b' }, { datasetId: 'g', previousStage: 's' }, { datasetId: 'g', previousStage: 's' }, { datasetId: 'q', previousStage: 'b' }, { datasetId: 's', previousStage: 's' }];

describe('lineage', () => {
  it('keeps only links between known datasets, once', () => {
    expect(buildEdges(IDS, SET)).toEqual([{ from: 'b', to: 's' }, { from: 's', to: 'g' }]);
  });
  it('puts each stage one column to the right of its source', () => {
    const l = layout(IDS, buildEdges(IDS, SET), (id) => LAYER[id]);
    const col = (id: string) => l.nodes.find((n) => n.id === id)!.col;
    expect([col('b'), col('s'), col('g'), col('x')]).toEqual([0, 1, 2, 0]);
    expect(l.columns.map((c) => c.label)).toEqual(['Bronze', 'Silver', 'Gold']);
    expect(l.width).toBeGreaterThan(3 * NODE_W);
  });
  it('places an unlinked dataset by its own layer', () => {
    const l = layout(['y', 'b'], [], (id) => LAYER[id]);
    expect(l.nodes.find((n) => n.id === 'y')!.col).toBe(2);
  });
  it('lines children up with their parents and survives a loop', () => {
    const edges = [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }];
    expect(() => layout(['a', 'b'], edges, () => '')).not.toThrow();
    const e2 = [{ from: 'p1', to: 'c1' }, { from: 'p2', to: 'c2' }];
    const l = layout(['p2', 'p1', 'c2', 'c1'], e2, () => '');
    const row = (id: string) => l.nodes.find((n) => n.id === id)!.row;
    expect(row('c1')).toBe(row('p1'));
    expect(row('c2')).toBe(row('p2'));
  });
  it('finds everything upstream and downstream', () => {
    expect([...chainOf('s', buildEdges(IDS, SET))].sort()).toEqual(['b', 'g', 's']);
  });
  it('tells where a problem starts', () => {
    const edges = buildEdges(IDS, SET);
    expect(problemOrigin('b', edges, new Set(['b', 's']))).toEqual({ kind: 'origin', from: '' });
    expect(problemOrigin('s', edges, new Set(['b', 's']))).toEqual({ kind: 'inherited', from: 'b' });
    expect(problemOrigin('g', edges, new Set(['b', 's']))).toEqual({ kind: 'ok', from: '' });
    expect(problemOrigin('g', edges, new Set(['g']))).toEqual({ kind: 'origin', from: '' });
  });
});
