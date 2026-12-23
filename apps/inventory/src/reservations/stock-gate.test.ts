import { afterEach, describe, expect, it, vi } from 'vitest';
import { StockGate } from './stock-gate.js';

describe('StockGate', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('admits anything it knows nothing about', () => {
    expect(new StockGate().admits('s:p', 5)).toBe(true);
  });

  it('rejects quantities above the remembered level, and only those', () => {
    const gate = new StockGate();
    gate.remember('s:p', 2);
    expect(gate.admits('s:p', 3)).toBe(false);
    expect(gate.admits('s:p', 2)).toBe(true);
    expect(gate.admits('s:other', 3)).toBe(true);
  });

  it('forgets on request and after a second', () => {
    vi.useFakeTimers();
    const gate = new StockGate();
    gate.remember('a:p', 0);
    gate.remember('b:p', 0);

    gate.forget('a:p');
    expect(gate.admits('a:p', 1)).toBe(true);

    vi.advanceTimersByTime(999);
    expect(gate.admits('b:p', 1)).toBe(false);
    vi.advanceTimersByTime(1);
    expect(gate.admits('b:p', 1)).toBe(true);
  });
});
