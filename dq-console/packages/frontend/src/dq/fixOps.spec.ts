import { describe, expect, it } from 'vitest';
import { applyOp, fixText, shown, undoWindow, UNDO_DAYS } from './fixOps';

describe('fix operations', () => {
  it('changes case and trims like the notebook does', () => {
    expect(applyOp('upper', 'mh')).toBe('MH');
    expect(applyOp('lower', 'A@B.COM')).toBe('a@b.com');
    expect(applyOp('title', 'jOHN  van dER')).toBe('John  Van Der');
    expect(applyOp('trim', '  x ')).toBe('x');
  });
  it('sets a value or clears it, and keeps empty as empty', () => {
    expect(applyOp('set', 'old', 'Maharashtra')).toBe('Maharashtra');
    expect(applyOp('null', 'x')).toBeNull();
    expect(applyOp('upper', null)).toBeNull();
    expect(applyOp('trim', undefined)).toBeNull();
  });
  it('turns numbers into text first', () => {
    expect(applyOp('trim', 42)).toBe('42');
  });
  it('describes a fix in a few words', () => {
    expect(fixText('set', 'MH')).toBe('set to "MH"');
    expect(fixText('upper', '')).toBe('upper case');
    expect(shown(null)).toBe('(empty)');
    expect(shown('x'.repeat(80)).length).toBe(60);
  });
  it('allows undo for 7 days after the fix is applied, and not after', () => {
    const applied = '2026-12-01T10:00:00.000Z';
    const at = (iso: string) => Date.parse(iso);
    expect(UNDO_DAYS).toBe(7);
    const w = undoWindow(applied, at('2026-12-01T10:00:01Z'));
    expect(w.open).toBe(true);
    expect(w.daysLeft).toBe(7);
    expect(w.until?.toISOString()).toBe('2026-12-08T10:00:00.000Z');
    expect(undoWindow(applied, at('2026-12-08T09:59:00Z'))).toMatchObject({ open: true, daysLeft: 1 });
    expect(undoWindow(applied, at('2026-12-08T10:00:00Z'))).toMatchObject({ open: false, daysLeft: 0 });
    expect(undoWindow('', at('2026-12-01T10:00:00Z'))).toEqual({ open: false, until: null, daysLeft: 0 });
  });
});
