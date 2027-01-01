import { describe, expect, it } from 'vitest';
import { analyzeAgreement, type AgreementBar, type AgreementCandle } from '../src/footprint/agreement-migration.js';
import {
  chronologicalSplit,
  defaultSignals,
  evaluateSignal,
  fitPriceBuckets,
  futureResponse,
  nonOverlapping,
  outcomeStats,
  validateAgreement,
  wilson,
} from '../src/footprint/agreement-validation.js';

function series(n: number): AgreementBar[] {
  const out: AgreementBar[] = [];
  let px = 100;
  for (let k = 0; k < n; k++) {
    const o = px;
    px += Math.sin(k * 0.7) * 2 + (k % 5 === 0 ? -1 : 0.5);
    const lo = Math.min(o, px) - 0.5;
    const hi = Math.max(o, px) + 0.5;
    out.push({
      time: k,
      open: o,
      close: px,
      high: hi,
      low: lo,
      levels: [
        { price: Math.round(lo), buy: 20 + (k % 7) * 3, sell: 15 },
        { price: Math.round(hi), buy: 10, sell: 18 + (k % 3) * 4 },
      ],
    });
  }
  return out;
}
const cfg = { disagreement: { boxSize: 1, tickSize: 1 } };

describe('future response', () => {
  const rows = analyzeAgreement(series(40), { config: cfg });
  it('(Close(t+h) − Close(t)) / ATR(t−1) and null off the end or without ATR', () => {
    const t = 20;
    expect(futureResponse(rows, t, 3)).toBeCloseTo((rows[23]!.close - rows[20]!.close) / rows[20]!.atr!, 12);
    expect(futureResponse(rows, 38, 5)).toBeNull();
    expect(rows[0]!.atr).toBeNull();
    expect(futureResponse(rows, 0, 1)).toBeNull();
  });
  it('never uses a provisional candle', () => {
    const live = analyzeAgreement(series(40), { config: cfg, lastIsLive: true });
    expect(futureResponse(live, 38, 1)).toBeNull();
  });
});

describe('statistics', () => {
  it('wilson interval contains p and is narrower with more samples', () => {
    const a = wilson(0.6, 20)!;
    const b = wilson(0.6, 2000)!;
    expect(a[0]).toBeLessThan(0.6);
    expect(a[1]).toBeGreaterThan(0.6);
    expect(b[1] - b[0]).toBeLessThan(a[1] - a[0]);
    expect(wilson(0.5, 0)).toBeNull();
  });
  it('non-overlapping count', () => {
    expect(nonOverlapping([1, 2, 3, 4, 5, 6], 3)).toBe(2);
    expect(nonOverlapping([1, 5, 9], 3)).toBe(3);
  });
  it('outcome stats are direction adjusted and exclude zero moves from the hit rate', () => {
    const s = outcomeStats([
      { t: 0, dir: -1, fr: -1 },
      { t: 5, dir: -1, fr: 2 },
      { t: 10, dir: -1, fr: 0 },
      { t: 15, dir: 1, fr: 3 },
    ], 1);
    expect(s.n).toBe(4);
    expect(s.nDirectional).toBe(3);
    expect(s.hits).toBe(2);
    expect(s.hitRate).toBeCloseTo(2 / 3, 12);
    expect(s.meanReturn).toBeCloseTo((1 - 2 + 0 + 3) / 4, 12);
    expect(s.medianReturn).toBeCloseTo(0.5, 12);
  });
  it('empty input gives nulls, not numbers', () => {
    const s = outcomeStats([], 1);
    expect(s.hitRate).toBeNull();
    expect(s.meanReturn).toBeNull();
  });
});

describe('no look-ahead', () => {
  it('chronological split, in order', () => {
    expect(chronologicalSplit(100, 0.6)).toEqual({ inSample: [0, 60], outOfSample: [60, 100] });
  });

  it('in-sample results do not change when later candles are appended or altered', () => {
    const bars = series(120);
    const rowsA = analyzeAgreement(bars, { config: cfg });
    const altered = bars.map((b, i) => (i >= 60 ? { ...b, close: b.close + 50, high: b.high + 50 } : b));
    const rowsB = analyzeAgreement(altered, { config: cfg });
    const sig = defaultSignals()[0]!;
    const range: [number, number] = [0, 60];
    const buckets = fitPriceBuckets(rowsA, range);
    const a = evaluateSignal(rowsA, sig, defaultSignals(), range, 'in-sample', 3, buckets);
    const b = evaluateSignal(rowsB, sig, defaultSignals(), range, 'in-sample', 3, fitPriceBuckets(rowsB, range));
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it('an in-sample event never reads an outcome beyond its segment', () => {
    const rows = analyzeAgreement(series(80), { config: cfg });
    const always = { id: 'X', label: 'x', fn: () => 1 as const };
    const r = evaluateSignal(rows, always, [always], [0, 50], 'in-sample', 5, fitPriceBuckets(rows, [0, 50]));
    const usable = rows.slice(0, 45).filter((c) => c.atr != null).length;
    expect(r.signal.n).toBe(usable);
  });

  it('validateAgreement ignores the forming candle and reports every signal × horizon × segment', () => {
    const rows: AgreementCandle[] = analyzeAgreement(series(150), { config: cfg, lastIsLive: true });
    const rep = validateAgreement(rows);
    expect(rep.split.outOfSample[1]).toBe(149);
    expect(rep.results.length).toBe(defaultSignals().length * 4 * 2);
    for (const res of rep.results) expect(res.baselines[0]!.id).toBe('UNCONDITIONAL');
  });
});
