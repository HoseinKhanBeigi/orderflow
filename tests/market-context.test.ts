import { describe, expect, it } from 'vitest';
import {
  MarketContextTracker,
  analyzeMarketContext,
  classifyContextState,
  contextPanel,
  featureWindowStats,
  spatialConcentration,
  territoryRetention,
  type MarketContextBar,
} from '../src/footprint/market-context.js';
import { analyzeDisagreementCandle } from '../src/footprint/disagreement.js';

const CFG = { boxSize: 1, tickSize: 1 };

type Lv = { price: number; buy: number; sell: number };

function bar(time: number, open: number, close: number, levels: Lv[], hi?: number, lo?: number): MarketContextBar {
  const prices = levels.map((l) => l.price);
  return {
    time,
    open,
    close,
    high: hi ?? Math.max(open, close, ...prices),
    low: lo ?? Math.min(open, close, ...prices),
    levels,
  };
}

/** Plain bar with one level at each integer between low and high, split buy/sell. */
function simple(time: number, open: number, close: number, buy: number, sell: number): MarketContextBar {
  const lo = Math.floor(Math.min(open, close));
  const hi = Math.ceil(Math.max(open, close));
  const levels: Lv[] = [];
  const n = hi - lo + 1;
  for (let p = lo; p <= hi; p++) levels.push({ price: p, buy: buy / n, sell: sell / n });
  return bar(time, open, close, levels);
}

function spatialOf(levels: Lv[], close: number, atr: number | null = 2, prev = null) {
  const dis = analyzeDisagreementCandle({ time: 0, open: close, close, levels }, { config: CFG });
  return spatialConcentration(dis, atr, prev);
}

describe('Module 5 · territory retention verification', () => {
  it('Test A: 100 → 110, close 107 → 70%', () => {
    expect(territoryRetention(100, 110, 107)).toBeCloseTo(0.7, 12);
  });
  it('Test B: 110 → 100, close 103 → 70%', () => {
    expect(territoryRetention(110, 100, 103)).toBeCloseTo(0.7, 12);
  });
  it('Test C: 100 → 110, close 98 → −20% (not clipped)', () => {
    expect(territoryRetention(100, 110, 98)).toBeCloseTo(-0.2, 12);
  });
  it('Test D: 100 → 110, close 115 → 150% (not clipped)', () => {
    expect(territoryRetention(100, 110, 115)).toBeCloseTo(1.5, 12);
  });
  it('zero movement is undefined, not 0 or ∞', () => {
    expect(territoryRetention(100, 100, 105)).toBeNull();
  });
});

describe('Module 1 · spatial concentration', () => {
  const levels: Lv[] = [
    { price: 102, buy: 300, sell: 100 },
    { price: 101, buy: 100, sell: 100 },
    { price: 100, buy: 0, sell: 400 },
  ];

  it('volume, buy, sell and effort centres are independent weighted means', () => {
    const s = spatialOf(levels, 101);
    expect(s.volumeCenter).toBeCloseTo((102 * 400 + 101 * 200 + 100 * 400) / 1000, 10);
    expect(s.buyCenter).toBeCloseTo((102 * 300 + 101 * 100) / 400, 10);
    expect(s.sellCenter).toBeCloseTo((102 * 100 + 101 * 100 + 100 * 400) / 600, 10);
    // |D|: 200 at 102, 0 at 101, 400 at 100
    expect(s.effortCenter).toBeCloseTo((102 * 200 + 100 * 400) / 600, 10);
  });

  it('close vs centres and separation are divided by prior ATR', () => {
    const s = spatialOf(levels, 101, 2);
    expect(s.closeVsBuyCenter).toBeCloseTo((101 - 101.75) / 2, 10);
    expect(s.buySellSeparation).toBeCloseTo((101.75 - s.sellCenter!) / 2, 10);
  });

  it('missing or zero ATR leaves normalized values null, raw centres intact', () => {
    const s = spatialOf(levels, 101, null);
    expect(s.volumeCenter).not.toBeNull();
    expect(s.closeVsVolumeCenter).toBeNull();
    expect(s.buySellSeparation).toBeNull();
  });

  it('distribution keeps INSIDE_CLOSE separate and shares use each side’s own total', () => {
    const s = spatialOf(levels, 101);
    const d = s.distribution;
    expect(d.buyAbove).toBe(300);
    expect(d.buyInside).toBe(100);
    expect(d.buyBelow).toBe(0);
    expect(d.sellBelow).toBe(400);
    expect(d.buyAbovePct).toBeCloseTo(0.75, 12);
    expect(d.sellInsidePct).toBeCloseTo(100 / 600, 12);
    expect((d.buyAbovePct ?? 0) + (d.buyBelowPct ?? 0) + (d.buyInsidePct ?? 0)).toBeCloseTo(1, 12);
  });

  it('dominant boxes, with close position', () => {
    const s = spatialOf(levels, 101);
    expect(s.dominant.maxBuy?.price).toBe(102);
    expect(s.dominant.maxBuy?.close).toBe('BELOW');
    expect(s.dominant.maxSell?.price).toBe(100);
    expect(s.dominant.maxSell?.close).toBe('ABOVE');
    expect(s.dominant.maxAbsDelta?.price).toBe(100);
  });

  it('ties are reported and broken toward the close, then the higher price', () => {
    const tie: Lv[] = [
      { price: 103, buy: 0, sell: 500 },
      { price: 101, buy: 0, sell: 500 },
      { price: 100, buy: 0, sell: 500 },
    ];
    const s = spatialOf(tie, 101);
    expect(s.dominant.poc?.tieCount).toBe(3);
    expect(s.dominant.poc?.price).toBe(101);
    const s2 = spatialOf([{ price: 102, buy: 1, sell: 0 }, { price: 100, buy: 1, sell: 0 }], 101);
    expect(s2.dominant.maxBuy?.price).toBe(102);
    expect(s2.dominant.maxBuy?.tieCount).toBe(2);
  });

  it('zero-volume boxes are ignored; zero delta gives no effort centre', () => {
    const s = spatialOf([{ price: 101, buy: 0, sell: 0 }, { price: 100, buy: 50, sell: 50 }], 100);
    expect(s.volumeCenter).toBe(100);
    expect(s.effortCenter).toBeNull();
    expect(s.dominant.maxAbsDelta).toBeNull();
    expect(s.dominant.strongestBuyDisagreement).toBeNull();
  });

  it('one-level and two-level candles', () => {
    const one = spatialOf([{ price: 100, buy: 10, sell: 5 }], 100);
    expect(one.volumeCenter).toBe(100);
    expect(one.distribution.buyInsidePct).toBe(1);
    const two = spatialOf([{ price: 101, buy: 10, sell: 0 }, { price: 100, buy: 0, sell: 10 }], 99);
    expect(two.buyCenter).toBe(101);
    expect(two.sellCenter).toBe(100);
    expect(two.distribution.buyAbovePct).toBe(1);
  });

  it('empty candle has no centres', () => {
    const s = spatialOf([], 100);
    expect(s.volumeCenter).toBeNull();
    expect(s.distribution.buyAbovePct).toBeNull();
  });

  it('migration compares actual price coordinates across candles', () => {
    const s = spatialOf(levels, 101, 2, { volumeCenter: 100, buyCenter: 100, sellCenter: 100, effortCenter: null } as never);
    expect(s.volumeMigration).toBeCloseTo(s.volumeCenter! - 100, 10);
    expect(s.volumeMigrationAtr).toBeCloseTo((s.volumeCenter! - 100) / 2, 10);
    expect(s.volumeMigrationDir).toBe('UP');
    expect(s.effortMigration).toBeNull();
  });

  it('changing footprint aggregation keeps totals and the close split, centres move < one box', () => {
    const fine: Lv[] = [
      { price: 100, buy: 10, sell: 30 },
      { price: 101, buy: 20, sell: 10 },
      { price: 102, buy: 40, sell: 5 },
      { price: 103, buy: 30, sell: 5 },
    ];
    const a = spatialConcentration(
      analyzeDisagreementCandle({ time: 0, open: 100, close: 104, levels: fine }, { config: CFG }), 2, null);
    const coarse: Lv[] = [
      { price: 100.5, buy: 30, sell: 40 },
      { price: 102.5, buy: 70, sell: 10 },
    ];
    const b = spatialConcentration(
      analyzeDisagreementCandle({ time: 0, open: 100, close: 104, levels: coarse }, { config: { boxSize: 2, tickSize: 1 } }), 2, null);
    expect(b.distribution.buyBelow).toBe(a.distribution.buyBelow);
    expect(b.distribution.sellBelow).toBe(a.distribution.sellBelow);
    expect(Math.abs(b.volumeCenter! - a.volumeCenter!)).toBeLessThan(1);
    expect(Math.abs(b.buyCenter! - a.buyCenter!)).toBeLessThan(1);
  });
});

/** Warm-up of flat bars so ATR and the effort baseline exist. */
function warmup(n: number, start = 0): MarketContextBar[] {
  const out: MarketContextBar[] = [];
  for (let i = 0; i < n; i++) {
    const o = 100 + (i % 2);
    out.push(simple(start + i, o, o + (i % 2 ? -1 : 1), 100 + (i % 3) * 20, 100));
  }
  return out;
}

describe('Module 2 · territory through the series', () => {
  it('fixed expansion reference keeps origin and accumulates opposing effort', () => {
    const bars = warmup(12);
    // ATR of warm-up ≈ 1–2. Big bullish expansion: 101 → 110.
    bars.push(simple(12, 101, 110, 2000, 200));
    bars.push(simple(13, 110, 107, 100, 600)); // opposing selling, 2/3 of move... retention (107−101)/9
    bars.push(simple(14, 107, 105, 100, 900));
    // 3-point pullbacks would themselves be expansions at 1× ATR; 2× keeps only the 9-point move.
    const rows = analyzeMarketContext(bars, { config: { effortMinHistory: 5, expansionBodyAtr: 2 } });
    const r13 = rows[13]!.territory.expansion!;
    const r14 = rows[14]!.territory.expansion!;
    expect(rows[12]!.isExpansion).toBe(true);
    expect(r13.refTime).toBe(12);
    expect(r14.refTime).toBe(12);
    expect(r13.origin).toBe(101);
    expect(r13.retention).toBeCloseTo(6 / 9, 10);
    expect(r14.retention).toBeCloseTo(4 / 9, 10);
    expect(r14.retentionChange).toBeCloseTo(4 / 9 - 6 / 9, 8);
    expect(r13.opposingEffort).toBeCloseTo(500, 6);
    expect(r14.cumOpposing).toBeCloseTo(500 + 800, 6);
    expect(r14.barsSince).toBe(2);
    expect(r14.originErased).toBe(false);
    expect(r14.retracement).toBeCloseTo(1 - 4 / 9, 10);
  });

  it('the expansion candle itself is not its own reference (known only at its close)', () => {
    const bars = warmup(12);
    bars.push(simple(12, 101, 110, 2000, 200));
    const rows = analyzeMarketContext(bars);
    expect(rows[12]!.territory.expansion?.refTime ?? null).not.toBe(12);
  });

  it('method A uses the previous candle; changes are not compared across references', () => {
    const bars = warmup(8);
    bars.push(simple(8, 100, 104, 300, 100));
    bars.push(simple(9, 104, 103, 100, 300));
    const rows = analyzeMarketContext(bars);
    const p = rows[9]!.territory.previous!;
    expect(p.method).toBe('PREVIOUS');
    expect(p.origin).toBe(100);
    expect(p.retention).toBeCloseTo(0.75, 10);
    expect(p.retentionChange).toBeNull();
  });

  it('origin crossed → negative retention and originErased', () => {
    const bars = warmup(12);
    bars.push(simple(12, 101, 110, 2000, 200));
    bars.push(simple(13, 110, 99, 100, 3000));
    const rows = analyzeMarketContext(bars);
    const t = rows[13]!.territory.expansion!;
    expect(t.retention).toBeCloseTo(-2 / 9, 10);
    expect(t.originErased).toBe(true);
  });

  it('structure distinguishes wick penetration from a close outside the boundary', () => {
    const bars = [
      bar(0, 100, 101, [{ price: 100, buy: 1, sell: 1 }], 102, 99),
      bar(1, 101, 101.5, [{ price: 101, buy: 1, sell: 1 }], 103, 100), // wick above 102, close inside
      bar(2, 101.5, 104, [{ price: 103, buy: 1, sell: 1 }], 104.5, 101), // close above 103
    ];
    const rows = analyzeMarketContext(bars);
    expect(rows[1]!.structure.failedBreakUp).toBe(true);
    expect(rows[1]!.structure.acceptedAbove).toBe(false);
    expect(rows[2]!.structure.acceptedAbove).toBe(true);
    expect(rows[2]!.structure.failedBreakUp).toBe(false);
    expect(rows[2]!.structure.higherHigh).toBe(true);
    expect(rows[2]!.structure.higherLow).toBe(true);
    expect(rows[0]!.structure.higherHigh).toBeNull();
  });
});

describe('Module 3 · sequential confirmation', () => {
  it('feature stats: diffs, slope, runs, persistence and sign reversals', () => {
    const s = featureWindowStats([1, 2, 4, 3, null, 5]);
    expect(s.valid).toBe(5);
    expect(s.diff1).toBe(2);
    expect(s.diff2).toBe(3); // 2 − (−1)
    expect(s.risingRun).toBe(1);
    expect(s.fallingRun).toBe(0);
    expect(s.directionalPersistence).toBeCloseTo(3 / 4, 12);
    expect(s.signReversals).toBe(0);
    expect(featureWindowStats([1, -1, 1]).signReversals).toBe(2);
    expect(featureWindowStats([]).slope).toBeNull();
  });

  it('three consecutive matches differ from three scattered matches (run)', () => {
    const base = { window: 5, matching: 4, contradicting: 0, evaluable: 4, matchingCandles: 3, persistence: 0.6 };
    const consecutive = classifyContextState({ ...base, run: 3 }, 5, { state: 'PERSISTENT', persistence: 0.6, run: 2 }, 0.6);
    const scattered = classifyContextState({ ...base, run: 1 }, 5, { state: 'PERSISTENT', persistence: 0.6, run: 2 }, 0.6);
    expect(consecutive).toBe('STRENGTHENING');
    expect(scattered).toBe('PERSISTENT');
  });

  it('state rules', () => {
    const r = (o: Partial<Parameters<typeof classifyContextState>[0]>) => ({ window: 5, matching: 4, contradicting: 0, evaluable: 4, matchingCandles: 4, persistence: 0.8, run: 4, ...o });
    expect(classifyContextState(r({}), 4, null, 0.6)).toBe('INSUFFICIENT_DATA');
    expect(classifyContextState(r({ evaluable: 2, matching: 2 }), 5, null, 0.6)).toBe('INSUFFICIENT_DATA');
    expect(classifyContextState(r({ matching: 2, contradicting: 2 }), 5, null, 0.6)).toBe('CONFLICTING');
    expect(classifyContextState(r({ matching: 1, contradicting: 3 }), 5, { state: 'PERSISTENT', persistence: 1, run: 5 }, 0.6)).toBe('REVERSING');
    expect(classifyContextState(r({ matching: 1, contradicting: 3 }), 5, null, 0.6)).toBe('NONE');
    expect(classifyContextState(r({ matching: 1, contradicting: 1 }), 5, null, 0.6)).toBe('NONE');
    expect(classifyContextState(r({ matching: 1, contradicting: 1 }), 5, { state: 'PERSISTENT', persistence: 1, run: 5 }, 0.6)).toBe('WEAKENING');
    expect(classifyContextState(r({ matchingCandles: 1, persistence: 0.2, run: 1 }), 5, null, 0.6)).toBe('ISOLATED');
    expect(classifyContextState(r({ matchingCandles: 2, persistence: 0.4, run: 2 }), 5, null, 0.6)).toBe('EMERGING');
    expect(classifyContextState(r({}), 5, null, 0.6)).toBe('PERSISTENT');
    expect(classifyContextState(r({ matching: 3 }), 5, { state: 'PERSISTENT', persistence: 1, run: 5 }, 0.6)).toBe('WEAKENING');
    expect(classifyContextState(r({ matching: 3 }), 5, null, 0.6)).toBe('NONE');
  });

  it('conflicting conditions are not forced into a pattern', () => {
    // Bullish structural progress while volume centre migrates down: E cannot be a full match.
    const bars = warmup(12);
    let px = 101;
    for (let i = 0; i < 6; i++) {
      const o = px;
      px += 1;
      bars.push(bar(12 + i, o, px, [{ price: o - 3 - i, buy: 500, sell: 100 }, { price: px, buy: 10, sell: 10 }]));
    }
    const rows = analyzeMarketContext(bars);
    const e = rows[rows.length - 1]!.sequence!.patterns.E.windows[5]!;
    const statuses = e.conditions.map((c) => c.status);
    expect(statuses).toContain('MATCH');
    expect(statuses).toContain('CONTRA');
    expect(['CONFLICTING', 'NONE', 'WEAKENING', 'REVERSING']).toContain(e.state);
  });

  it('bullish retention (C) is recognised after an expansion with opposing selling', () => {
    const bars = warmup(14);
    bars.push(simple(14, 101, 112, 3000, 200));
    let c = 112;
    for (let k = 0; k < 5; k++) {
      const o = c;
      c = o - 0.3;
      bars.push(simple(15 + k, o, c, 100, 200 + k * 150)); // opposing selling rises, territory kept
    }
    const rows = analyzeMarketContext(bars, { config: { effortMinHistory: 5 } });
    const last = rows[rows.length - 1]!;
    const w = last.sequence!.patterns.C.windows[5]!;
    expect(w.conditions.every((x) => x.status === 'MATCH')).toBe(true);
    expect(['PERSISTENT', 'STRENGTHENING']).toContain(w.state);
    expect(w.persistence).toBe(1);
    expect(last.sequence!.patterns.D.windows[5]!.state).toBe('NONE');
    expect(last.sequence!.headline?.id).toBe('C');
    expect(contextPanel(last).context).toBe(w.state);
  });

  it('insufficient history → INSUFFICIENT_DATA on the larger windows', () => {
    const rows = analyzeMarketContext(warmup(4));
    const seq = rows[3]!.sequence!;
    expect(seq.features[10]).toBeNull();
    expect(seq.patterns.A.windows[10]!.state).toBe('INSUFFICIENT_DATA');
  });
});

describe('live vs completed, no leakage, no repaint', () => {
  it('forming candle is provisional with no sequence; completed ones carry one', () => {
    const bars = warmup(10);
    const rows = analyzeMarketContext(bars, { lastIsLive: true, liveClose: 105 });
    const live = rows[rows.length - 1]!;
    expect(live.provisional).toBe(true);
    expect(live.sequence).toBeNull();
    expect(live.close).toBe(105);
    expect(rows[rows.length - 2]!.sequence).not.toBeNull();
    expect(contextPanel(live).context).toBeNull();
  });

  it('appending future candles never changes an earlier completed row (no future leakage)', () => {
    const bars = warmup(14);
    bars.push(simple(14, 101, 110, 2000, 200));
    for (let k = 0; k < 6; k++) bars.push(simple(15 + k, 109 - k, 108 - k, 100, 400));
    const short = analyzeMarketContext(bars.slice(0, 17));
    const long = analyzeMarketContext(bars);
    for (let i = 0; i < 17; i++) {
      expect(JSON.stringify(long[i])).toBe(JSON.stringify(short[i]));
    }
  });

  it('tracker freezes completed rows across live updates', () => {
    const bars = warmup(12);
    const t = new MarketContextTracker();
    const a = t.update(bars, { lastIsLive: true, liveClose: 101 });
    const frozen = a[5]!;
    const b = t.update([...bars, simple(12, 101, 102, 100, 100)], { lastIsLive: true, liveClose: 103 });
    expect(b[5]).toBe(frozen);
    expect(b[11]!.provisional).toBe(false);
    expect(b[11]!.sequence).not.toBeNull();
  });

  it('a data correction rebuilds that candle and everything after it', () => {
    const bars = warmup(12);
    const t = new MarketContextTracker();
    const a = t.update(bars);
    const fixed = [...bars];
    fixed[6] = simple(6, 100, 104, 900, 100);
    const b = t.update(fixed);
    expect(b[5]).toBe(a[5]);
    expect(b[6]).not.toBe(a[6]);
    expect(b[7]).not.toBe(a[7]);
    expect(JSON.stringify(b)).toBe(JSON.stringify(analyzeMarketContext(fixed)));
  });

  it('missing observations: NaN close or empty levels do not throw', () => {
    const bars = warmup(8);
    bars.push(bar(8, 100, 100, []));
    const rows = analyzeMarketContext(bars);
    expect(rows[8]!.totalVolume).toBe(0);
    expect(rows[8]!.normalizedEffort).toBeNull();
    expect(rows[8]!.spatial.volumeCenter).toBeNull();
  });
});
