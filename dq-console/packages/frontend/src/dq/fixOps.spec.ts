import { describe, expect, it } from 'vitest';
import { applyOp, fixText, shown } from './fixOps';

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
});
