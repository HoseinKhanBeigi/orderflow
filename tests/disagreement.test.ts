import { describe, expect, it } from 'vitest';
import {
  DisagreementTracker,
  analyzeDisagreementCandle,
  analyzeDisagreementSeries,
  disagreementPosition,
  classifyBox,
  classifyDisagreementBoxes,
  closePosition,
  globalDisagreement,
  resolveDisagreementConfig,
  type DisagreementBarInput,
  type DisagreementLevelInput,
} from '../src/footprint/disagreement.js';

const K = 1_000;
/** One box [99.5, 100.5] (row size 1, tick 1) unless overridden. */
const CFG = { boxSize: 1, tickSize: 1 };

function box(price: number, bid: number, ask: number): DisagreementLevelInput {
  return { price, buy: ask, sell: bid };
}

function one(level: DisagreementLevelInput, close: number, config = CFG) {
  const { boxes } = classifyDisagreementBoxes([level], { open: 100, close }, config);
  return boxes[0]!;
}

function bar(time: number, open: number, close: number, levels: DisagreementLevelInput[], extra: Partial<DisagreementBarInput> = {}): DisagreementBarInput {
  const prices = levels.map((l) => l.price);
  return {
    time,
    open,
    close,
    high: Math.max(open, close, ...prices),
    low: Math.min(open, close, ...prices),
    levels,
    ...extra,
  };
}

describe('local classification: verification cases', () => {
  it('Case A: bid 200K, ask 900K, close below → BUY_DISAGREEMENT', () => {
    const b = one(box(100, 200 * K, 900 * K), 97);
    expect(b.position).toBe('BELOW');
    expect(b.classification).toBe('BUY_DISAGREEMENT');
    expect(b.delta).toBe(700 * K);
    expect(b.effort).toBeCloseTo(700 / 1100, 12);
    expect(b.responseTicks).toBe(-2.5); // (97 − 99.5) / 1
  });

  it('Case B: bid 900K, ask 200K, close above → SELL_DISAGREEMENT', () => {
    const b = one(box(100, 900 * K, 200 * K), 103);
    expect(b.position).toBe('ABOVE');
    expect(b.classification).toBe('SELL_DISAGREEMENT');
    expect(b.delta).toBe(-700 * K);
    expect(b.responseTicks).toBe(2.5); // (103 − 100.5) / 1
  });

  it('Case C: bid 200K, ask 900K, close above → BUY_AGREEMENT', () => {
    expect(one(box(100, 200 * K, 900 * K), 103).classification).toBe('BUY_AGREEMENT');
  });

  it('Case D: bid 900K, ask 200K, close below → SELL_AGREEMENT', () => {
    expect(one(box(100, 900 * K, 200 * K), 97).classification).toBe('SELL_AGREEMENT');
  });

  it('Case E: close inside the box with nonzero delta → UNRESOLVED, R = 0', () => {
    const b = one(box(100, 200 * K, 900 * K), 100.2);
    expect(b.position).toBe('INSIDE');
    expect(b.classification).toBe('UNRESOLVED');
    expect(b.responseTicks).toBe(0);
    expect(b.strength).toBe(0);
  });
});

describe('local classification: edge cases', () => {
  it('skips zero-volume and invalid boxes', () => {
    const { boxes, skipped, totalVolume } = classifyDisagreementBoxes(
      [
        box(100, 0, 0),
        { price: 101, buy: Number.NaN, sell: 5 },
        { price: 102, buy: -1, sell: 5 },
        { price: Number.POSITIVE_INFINITY, buy: 1, sell: 1 },
        { price: 103, buy: 1, sell: 1, low: 104, high: 103 },
        box(99, 10, 30),
      ],
      { open: 100, close: 97 },
      CFG,
    );
    expect(skipped).toBe(5);
    expect(boxes).toHaveLength(1);
    expect(totalVolume).toBe(40);
  });

  it('zero delta is BALANCED even when the close is outside the box', () => {
    expect(one(box(100, 500, 500), 97).classification).toBe('BALANCED');
    expect(one(box(100, 500, 500), 100).classification).toBe('BALANCED');
    expect(classifyBox(0, 'ABOVE')).toBe('BALANCED');
  });

  it('a close exactly on a boundary is INSIDE (L ≤ C ≤ H)', () => {
    expect(closePosition(100.5, 99.5, 100.5)).toBe('INSIDE');
    expect(closePosition(99.5, 99.5, 100.5)).toBe('INSIDE');
    expect(one(box(100, 200, 900), 100.5).classification).toBe('UNRESOLVED');
    expect(one(box(100, 200, 900), 99.5).classification).toBe('UNRESOLVED');
    // One unit past the boundary resolves.
    expect(one(box(100, 200, 900), 99.49).classification).toBe('BUY_DISAGREEMENT');
  });

  it('boundaries survive float noise (0.1 + 0.2 style prices)', () => {
    const b = one({ price: 0.3, buy: 900, sell: 200 }, 0.35, { boxSize: 0.1, tickSize: 0.1 });
    expect(b.low).toBe(0.25);
    expect(b.high).toBe(0.35);
    expect(b.position).toBe('INSIDE');
  });

  it('uses explicit low/high boundaries over the box centre', () => {
    // Centre 100, but the box really covers [100, 101]: a 100.2 close is inside, not above.
    const b = one({ price: 100, buy: 200, sell: 900, low: 100, high: 101 }, 100.2);
    expect(b.position).toBe('INSIDE');
  });

  it('default box size follows the footprint row size', () => {
    const b = one(box(150, 1, 3), 140, {} as typeof CFG); // tickSize(150) = 0.5
    expect(b.low).toBe(149.75);
    expect(b.high).toBe(150.25);
    expect(b.tick).toBe(0.5);
    expect(b.responseTicks).toBe(-19.5);
  });

  it('one-level candle: global and local both read', () => {
    const c = analyzeDisagreementCandle(bar(1, 100, 99, [box(100, 200 * K, 900 * K)]), { config: { boxSize: 0.5, tickSize: 0.5 } });
    expect(c.boxes).toHaveLength(1);
    expect(c.boxes[0]!.classification).toBe('BUY_DISAGREEMENT');
    expect(c.buyDisagreementRatio).toBe(1);
    expect(c.sellDisagreementRatio).toBe(0);
    expect(c.disagreementBalance).toBe(-1);
    expect(c.global).toBe('GLOBAL_BUY_DISAGREEMENT');
  });

  it('keeps raw classification for boxes that fail the thresholds', () => {
    const b = one(box(100, 490, 510), 97, { ...CFG, minImbalance: 0.25 } as typeof CFG);
    expect(b.classification).toBe('BUY_DISAGREEMENT');
    expect(b.passes.imbalance).toBe(false);
    expect(b.significant).toBe(false);
    expect(b.marker).toBeNull();
  });
});

describe('strength', () => {
  it('is |E| × V/Total × min(|R|/scale, 1) with each part kept', () => {
    const { boxes } = classifyDisagreementBoxes(
      [box(100, 200, 900), box(98, 600, 300)],
      { open: 99, close: 96 },
      { ...CFG, distanceScale: 10 },
    );
    const top = boxes.find((b) => b.price === 100)!;
    expect(top.imbalanceStrength).toBeCloseTo(700 / 1100, 12);
    expect(top.volumeWeight).toBeCloseTo(1100 / 2000, 12);
    expect(top.responseDistance).toBe(3.5);
    expect(top.distanceWeight).toBeCloseTo(0.35, 12);
    expect(top.strength).toBeCloseTo((700 / 1100) * (1100 / 2000) * 0.35, 12);
  });

  it('distance weight saturates at 1', () => {
    const b = one(box(100, 200, 900), 50, { ...CFG, distanceScale: 4 } as typeof CFG);
    expect(b.distanceWeight).toBe(1);
  });

  it('rejects a non-positive distance scale', () => {
    expect(() => resolveDisagreementConfig({ distanceScale: 0 })).toThrow(RangeError);
    expect(() => resolveDisagreementConfig({ distanceScale: -1 })).toThrow(RangeError);
    expect(() => resolveDisagreementConfig({ distanceScale: Number.NaN })).toThrow(RangeError);
  });

  it('marks only significant disagreements above minStrength, with intensity', () => {
    const { boxes } = classifyDisagreementBoxes(
      [box(105, 100, 900), box(104, 900, 100), box(100, 10, 12)],
      { open: 104, close: 101 },
      { ...CFG, minVolumeShare: 0.05, minImbalance: 0.25, minResponseTicks: 2, minStrength: 0.01, strengthFullScale: 0.1 },
    );
    const strong = boxes.find((b) => b.price === 105)!;
    expect(strong.marker).toBe('BD');
    expect(strong.intensity).toBeGreaterThan(0);
    expect(strong.intensity).toBeLessThanOrEqual(1);
    // 104 is SELL_AGREEMENT (close below): not a disagreement, no marker.
    expect(boxes.find((b) => b.price === 104)!.marker).toBeNull();
    // 100 is tiny and the close sits inside it.
    expect(boxes.find((b) => b.price === 100)!.marker).toBeNull();
  });
});

describe('candle aggregation and global disagreement', () => {
  it('multiple conflicting boxes: sums |D| per class and splits ratios', () => {
    // Close 100.0 → box 100 is INSIDE.
    const c = analyzeDisagreementCandle(
      bar(1, 99, 100, [
        box(103, 100, 500), // D +400, close below → BUY_DISAGREEMENT
        box(102, 300, 100), // D −200, close below → SELL_AGREEMENT
        box(100, 50, 150), //  D +100, inside → UNRESOLVED
        box(98, 600, 100), //  D −500, close above → SELL_DISAGREEMENT
        box(97, 100, 400), //  D +300, close above → BUY_AGREEMENT
        box(96, 80, 80), //    D 0 → BALANCED
      ]),
      { config: CFG },
    );
    expect(c.buyDisagreement).toBe(400);
    expect(c.sellAgreement).toBe(200);
    expect(c.unresolvedEffort).toBe(100);
    expect(c.sellDisagreement).toBe(500);
    expect(c.buyAgreement).toBe(300);
    expect(c.totalDirectionalEffort).toBe(1500);
    expect(c.counts.BALANCED).toBe(1);
    expect(c.buyDisagreementRatio).toBeCloseTo(400 / 1500, 12);
    expect(c.sellDisagreementRatio).toBeCloseTo(500 / 1500, 12);
    expect(c.disagreementBalance).toBeCloseTo(100 / 1500, 12); // > 0: more selling disagreement
    expect(c.totalDisagreementRatio).toBeCloseTo(900 / 1500, 12);
    expect(c.candleDelta).toBe(400 - 200 + 100 - 500 + 300);
    expect(c.buyCentroid).toBe(103);
    expect(c.sellCentroid).toBe(98);
  });

  it('zero directional effort leaves ratios null instead of dividing by zero', () => {
    const c = analyzeDisagreementCandle(bar(1, 100, 101, [box(100, 50, 50), box(99, 20, 20)]), { config: CFG });
    expect(c.totalDirectionalEffort).toBe(0);
    expect(c.buyDisagreementRatio).toBeNull();
    expect(c.sellDisagreementRatio).toBeNull();
    expect(c.disagreementBalance).toBeNull();
    expect(c.totalDisagreementRatio).toBeNull();
    expect(c.global).toBe('NEUTRAL');
  });

  it('a candle with no volume is empty and neutral', () => {
    const c = analyzeDisagreementCandle(bar(1, 100, 101, [box(100, 0, 0)]), { config: CFG });
    expect(c.boxes).toHaveLength(0);
    expect(c.skippedBoxes).toBe(1);
    expect(c.totalVolume).toBe(0);
    expect(c.global).toBe('NEUTRAL');
  });

  it('global classes from candle delta vs close − open', () => {
    expect(globalDisagreement(10, -1)).toEqual({ global: 'GLOBAL_BUY_DISAGREEMENT', side: 'BUY' });
    expect(globalDisagreement(-10, 1)).toEqual({ global: 'GLOBAL_SELL_DISAGREEMENT', side: 'SELL' });
    expect(globalDisagreement(10, 1)).toEqual({ global: 'GLOBAL_AGREEMENT', side: 'BUY' });
    expect(globalDisagreement(-10, -1)).toEqual({ global: 'GLOBAL_AGREEMENT', side: 'SELL' });
    expect(globalDisagreement(0, 1).global).toBe('NEUTRAL');
    expect(globalDisagreement(10, 0).global).toBe('NEUTRAL');
  });

  it('local selling disagreement can coexist with global selling agreement', () => {
    // Net sell delta and a down close, yet a big seller box sits below the close.
    const c = analyzeDisagreementCandle(
      bar(1, 104, 101, [
        box(104, 900, 100), // −800, close below → SELL_AGREEMENT
        box(103, 700, 100), // −600 → SELL_AGREEMENT
        box(99, 600, 100), //  −500, close above → SELL_DISAGREEMENT
      ]),
      { config: CFG },
    );
    expect(c.global).toBe('GLOBAL_AGREEMENT');
    expect(c.globalSide).toBe('SELL');
    expect(c.sellDisagreement).toBe(500);
    expect(c.sellDisagreementRatio).toBeCloseTo(500 / 1900, 12);
  });
});

/** Candle whose single heavy box sits above the close → buy disagreement. */
function buyDisBar(time: number, price: number, ask: number, bid = 100): DisagreementBarInput {
  return bar(time, price, price - 3, [box(price, bid, ask), box(price - 3, 100, 100)]);
}
/** Candle whose single heavy box sits below the close → sell disagreement. */
function sellDisBar(time: number, price: number, bid: number, ask = 100): DisagreementBarInput {
  return bar(time, price, price + 3, [box(price, bid, ask), box(price + 3, 100, 100)]);
}
/** Agreement only: no disagreement at all. */
function quietBar(time: number, price: number): DisagreementBarInput {
  return bar(time, price, price + 3, [box(price, 100, 900), box(price + 3, 100, 100)]);
}

describe('sequential analysis', () => {
  const cfg = { ...CFG, minVolumeShare: 0, minImbalance: 0, minResponseTicks: 0 };

  it('needs N completed candles for an N window and keeps the live candle out', () => {
    const bars = [buyDisBar(1, 100, 500), buyDisBar(2, 100, 600), buyDisBar(3, 100, 700), buyDisBar(4, 100, 800)];
    const rows = analyzeDisagreementSeries(bars, { config: cfg, lastIsLive: true });
    expect(rows[1]!.sequence!.windows[3]).toBeNull();
    expect(rows[2]!.sequence!.windows[3]).not.toBeNull();
    expect(rows[2]!.sequence!.windows[5]).toBeNull();
    expect(rows[3]!.provisional).toBe(true);
    expect(rows[3]!.sequence).toBeNull();
  });

  it('detects increasing vs decreasing disagreement in temporal order', () => {
    // Raising/lowering the counter-box share moves the buy ratio up or down.
    const rising = [1, 2, 3].map((t) => bar(t, 100, 97, [box(100, 100, 100 + 300 * t), box(97, 0, 600)]));
    const falling = [...rising].reverse().map((b, i) => ({ ...b, time: i + 1 }));
    const up = analyzeDisagreementSeries(rising, { config: cfg });
    const down = analyzeDisagreementSeries(falling, { config: cfg });
    expect(up[2]!.sequence!.windows[3]!.buyTrend).toBe('INCREASING');
    expect(down[2]!.sequence!.windows[3]!.buyTrend).toBe('DECREASING');
    expect(up[2]!.sequence!.windows[3]!.sellTrend).toBe('FLAT');
    // Same endpoints, different order → opposite balance change.
    expect(up[2]!.sequence!.windows[3]!.balanceChange!).toBeLessThan(0);
    expect(down[2]!.sequence!.windows[3]!.balanceChange!).toBeGreaterThan(0);
  });

  it('tracks persistence streaks and polarity transitions', () => {
    const bars = [
      buyDisBar(1, 100, 900),
      buyDisBar(2, 100, 900),
      sellDisBar(3, 100, 900),
      quietBar(4, 100),
      buyDisBar(5, 100, 900),
    ];
    const rows = analyzeDisagreementSeries(bars, { config: cfg });
    expect(rows.map((r) => r.sequence!.buyStreak)).toEqual([1, 2, 0, 0, 1]);
    expect(rows.map((r) => r.sequence!.sellStreak)).toEqual([0, 0, 1, 0, 0]);
    expect(rows.map((r) => r.sequence!.anyStreak)).toEqual([1, 2, 3, 0, 1]);
    expect(rows.map((r) => r.sequence!.polarity)).toEqual(['BUY', 'BUY', 'SELL', 'NONE', 'BUY']);
    expect(rows.map((r) => r.sequence!.polarityTransition)).toEqual([false, false, true, false, true]);
    expect(rows[4]!.sequence!.windows[5]!.polarityTransitions).toBe(2);
  });

  it('finds repeated disagreement at identical price zones with real coordinates', () => {
    const bars = [buyDisBar(1, 110, 900), buyDisBar(2, 105, 900), buyDisBar(3, 110, 900)];
    const zones = analyzeDisagreementSeries(bars, { config: cfg })[2]!.sequence!.windows[3]!.repeatedZones;
    expect(zones).toHaveLength(1);
    expect(zones[0]).toEqual({ side: 'BUY', low: 109.5, high: 110.5, count: 2, times: [1, 3] });
  });

  it('measures disagreement migration across price levels', () => {
    const bars = [buyDisBar(1, 100, 900), buyDisBar(2, 102, 900), buyDisBar(3, 104, 900)];
    const w = analyzeDisagreementSeries(bars, { config: cfg })[2]!.sequence!.windows[3]!;
    expect(w.buyMigrationTicks).toBeCloseTo(2, 9);
    expect(w.sellMigrationTicks).toBeNull();
  });
});

describe('real-time behaviour', () => {
  const cfg = { ...CFG, minVolumeShare: 0, minImbalance: 0, minResponseTicks: 0 };

  it('the provisional candle reclassifies as its close moves', () => {
    const bars = [quietBar(1, 100), bar(2, 100, 100, [box(100, 100, 900)])];
    const t = new DisagreementTracker(cfg);
    expect(t.update(bars, { lastIsLive: true, liveClose: 97 })[1]!.boxes[0]!.classification).toBe('BUY_DISAGREEMENT');
    expect(t.update(bars, { lastIsLive: true, liveClose: 103 })[1]!.boxes[0]!.classification).toBe('BUY_AGREEMENT');
    expect(t.update(bars, { lastIsLive: true, liveClose: 103 })[1]!.provisional).toBe(true);
  });

  it('freezes completed candles: later candles never change earlier results', () => {
    const t = new DisagreementTracker(cfg);
    const bars = [buyDisBar(1, 100, 900), sellDisBar(2, 100, 900), buyDisBar(3, 100, 700)];
    const first = t.update(bars, { lastIsLive: true });
    const snapshot = JSON.stringify(first.slice(0, 2));
    const frozen = first[1]!;
    const next = t.update([...bars, quietBar(4, 100)], { lastIsLive: true });
    expect(next[1]).toBe(frozen); // same object: not recomputed
    expect(JSON.stringify(next.slice(0, 2))).toBe(snapshot);
    expect(next[2]!.provisional).toBe(false);
    expect(next[3]!.provisional).toBe(true);
  });

  it('matches the stateless analysis (no hidden state, no future data)', () => {
    const bars = Array.from({ length: 14 }, (_, i) =>
      i % 3 === 0 ? buyDisBar(i, 100 + i, 400 + 50 * i) : i % 3 === 1 ? sellDisBar(i, 100 - i, 500 + 20 * i) : quietBar(i, 100));
    const t = new DisagreementTracker(cfg);
    for (let n = 1; n <= bars.length; n++) t.update(bars.slice(0, n), { lastIsLive: true });
    const tracked = t.update(bars, { lastIsLive: false });
    const fresh = analyzeDisagreementSeries(bars, { config: cfg });
    expect(JSON.stringify(tracked.map((c) => ({ ...c, index: 0 })))).toBe(JSON.stringify(fresh.map((c) => ({ ...c, index: 0 }))));
    // Prefix property: results for candle k never depend on candles after k.
    const prefix = analyzeDisagreementSeries(bars.slice(0, 8), { config: cfg });
    expect(JSON.stringify(prefix[7]!)).toBe(JSON.stringify(fresh[7]!));
  });

  it('recomputes a completed candle only when its own data is corrected', () => {
    const t = new DisagreementTracker(cfg);
    const b1 = buyDisBar(1, 100, 900);
    const bars = [b1, quietBar(2, 100)];
    const a = t.update(bars)[0]!;
    expect(t.update(bars)[0]).toBe(a);
    const corrected = { ...b1, levels: [box(100, 900, 100), box(97, 100, 100)] };
    const b = t.update([corrected, bars[1]!])[0]!;
    expect(b).not.toBe(a);
    expect(b.boxes[0]!.classification).toBe('SELL_AGREEMENT');
  });

  it('accepts the app level Map shape', () => {
    const levels = new Map<string, DisagreementLevelInput>([
      ['100.000000', box(100, 200, 900)],
      ['99.000000', box(99, 300, 300)],
    ]);
    const c = analyzeDisagreementCandle({ time: 1, open: 100, close: 97, levels }, { config: CFG });
    expect(c.boxes.map((b) => b.classification)).toEqual(['BUY_DISAGREEMENT', 'BALANCED']);
  });
});

describe('position reading from disagreement and unresolved', () => {
  const c = (bd: number, sd: number, un: number, total = 100) => ({
    buyDisagreementRatio: bd,
    sellDisagreementRatio: sd,
    unresolvedEffort: un * total,
    totalDirectionalEffort: total,
  });

  it('sellers failed (SD ≫ BD) → BUY', () => {
    const r = disagreementPosition(c(0.05, 0.4, 0.1));
    expect(r.side).toBe('BUY');
    expect(r.edge).toBeCloseTo(0.35, 12);
  });

  it('buyers failed (BD ≫ SD) → SELL', () => {
    expect(disagreementPosition(c(0.5, 0.1, 0.1)).side).toBe('SELL');
  });

  it('edge below minEdge → WAIT', () => {
    expect(disagreementPosition(c(0.2, 0.3, 0.1)).side).toBe('WAIT');
  });

  it('edge exactly at minEdge counts', () => {
    expect(disagreementPosition(c(0.1, 0.25, 0)).side).toBe('BUY');
  });

  it('mostly unresolved → WAIT even with a big edge', () => {
    const r = disagreementPosition(c(0, 0.45, 0.5));
    expect(r.side).toBe('WAIT');
    expect(r.reason).toMatch(/unresolved/);
  });

  it('no directional effort → WAIT with nulls', () => {
    const r = disagreementPosition({ buyDisagreementRatio: null, sellDisagreementRatio: null, unresolvedEffort: 0, totalDirectionalEffort: 0 });
    expect(r.side).toBe('WAIT');
    expect(r.edge).toBeNull();
  });

  it('works on a real analysed candle', () => {
    // 900K sells at 100, close 103 → sell disagreement dominates.
    const candle = analyzeDisagreementCandle(
      { time: 1, open: 100, close: 103, levels: [{ price: 100, buy: 100_000, sell: 900_000 }] },
      { config: { boxSize: 1, tickSize: 1 } },
    );
    expect(disagreementPosition(candle).side).toBe('BUY');
  });
});
