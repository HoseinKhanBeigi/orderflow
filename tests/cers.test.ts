import { describe, expect, it } from 'vitest';
import {
  CersEngine,
  agreementColor,
  annotateBarsWithCers,
  buildCandleSpine,
  compactLabelsForSpine,
  compareSpines,
} from '../src/footprint/cers.js';
import type { CersBarLike } from '../src/footprint/cers.js';

function bar(
  time: number,
  close: number,
  levels: Array<{ price: number; buy: number; sell: number }>,
  extras: Partial<CersBarLike> = {},
): CersBarLike {
  const prices = levels.map((l) => l.price);
  const high = Math.max(close, ...prices);
  const low = Math.min(close, ...prices);
  return {
    time,
    open: extras.open ?? close,
    high,
    low,
    close,
    levels,
    ...extras,
  };
}

describe('CERS local fields', () => {
  it('computes Volume, Delta, Effort, Response, Agreement, WeightedAgreement', () => {
    const spine = buildCandleSpine(
      bar(100, 105, [
        { price: 100, buy: 80, sell: 20 },
        { price: 110, buy: 10, sell: 10 },
      ]),
      10,
    );
    expect(spine.levels).toHaveLength(2);
    const low = spine.levels[0]!;
    expect(low.volume).toBe(100);
    expect(low.delta).toBe(60);
    expect(low.effort).toBeCloseTo(0.6, 8);
    expect(low.response).toBeCloseTo((105 - 100) / 10, 8);
    expect(low.agreement).toBeCloseTo(low.effort * low.response, 8);
    expect(low.weight).toBeCloseTo(100 / 120, 8);
    // WeightedAgreement = Volume × Agreement (raw mass, not share).
    expect(low.weightedAgreement).toBeCloseTo(low.volume * low.agreement, 8);
    expect(spine.spineAgreement).toBeCloseTo(
      spine.levels.reduce((s, lv) => s + lv.weightedAgreement, 0) /
        spine.levels.reduce((s, lv) => s + lv.volume, 0),
      8,
    );
    expect(spine.effectiveness).toBe(spine.spineAgreement);

    const tiny = buildCandleSpine(
      bar(101, 105, [
        { price: 100, buy: 0.9, sell: 0.1 },
        { price: 110, buy: 50, sell: 50 },
      ]),
      10,
    );
    expect(Math.abs(tiny.levels[0]!.effort)).toBeGreaterThan(0.7);
    expect(tiny.levels[0]!.volume).toBeLessThan(tiny.levels[1]!.volume);
    // Absolute volume is preserved independently of normalized effort.
    expect(tiny.levels[0]!.weight).toBeLessThan(tiny.levels[1]!.weight);
  });

  it('sorts low to high and omits unvisited levels', () => {
    const spine = buildCandleSpine(
      bar(1, 10, [
        { price: 12, buy: 1, sell: 0 },
        { price: 8, buy: 0, sell: 2 },
        { price: 10, buy: 0, sell: 0 },
      ]),
      1,
    );
    expect(spine.levels.map((l) => l.price)).toEqual([8, 12]);
  });

  it('supports one-level and two-level candles without inventing boxes', () => {
    const one = buildCandleSpine(bar(1, 10, [{ price: 10, buy: 40, sell: 10 }]), 2);
    expect(one.levels).toHaveLength(1);
    expect(one.slopes).toHaveLength(0);
    expect(one.transitions).toHaveLength(0);

    const two = buildCandleSpine(
      bar(2, 11, [
        { price: 10, buy: 10, sell: 40 },
        { price: 12, buy: 40, sell: 10 },
      ]),
      2,
    );
    expect(two.levels).toHaveLength(2);
    expect(two.slopes).toHaveLength(1);
  });

  it('marks response as candle-close proxy', () => {
    const spine = buildCandleSpine(bar(1, 10, [{ price: 9, buy: 2, sell: 1 }]), 2);
    expect(spine.levels[0]!.responseKind).toBe('candle-close-proxy');
  });
});

describe('CERS geometry, responses, and labels', () => {
  it('computes polarity, centers, internal/structural response', () => {
    const spine = buildCandleSpine(
      bar(
        50,
        102,
        [
          { price: 100, buy: 10, sell: 40 },
          { price: 101, buy: 30, sell: 10 },
          { price: 102, buy: 50, sell: 5 },
        ],
        { open: 100 },
      ),
      5,
      { previousClose: 101 },
    );
    expect(spine.strength).toBeGreaterThan(0);
    expect(spine.polarity).toBeGreaterThan(0);
    expect(spine.internalResponse).toBeCloseTo(2, 8);
    expect(spine.structuralResponse).toBeCloseTo(1, 8);
    expect(spine.buyCenter).not.toBeNull();
    expect(spine.sellCenter).not.toBeNull();
    expect(spine.separation).not.toBeNull();
    expect(spine.transitions.length).toBeGreaterThan(0);
    expect(agreementColor(0.5)).toBe('agree');
    expect(agreementColor(-0.5)).toBe('disagree');
    expect(agreementColor(0)).toBe('neutral');
  });

  it('returns null centers when a side has zero mass', () => {
    const spine = buildCandleSpine(
      bar(1, 10, [{ price: 10, buy: 5, sell: 0 }]),
      1,
    );
    expect(spine.buyCenter).toBe(10);
    expect(spine.sellCenter).toBeNull();
    expect(spine.separation).toBeNull();
  });

  it('labels EFFORT / RESPONSE / LOCATION with explicit thresholds', () => {
    const buyWith = buildCandleSpine(
      bar(
        1,
        112,
        [
          { price: 100, buy: 5, sell: 1 },
          { price: 110, buy: 80, sell: 10 },
        ],
        { open: 100 },
      ),
      5,
    );
    expect(buyWith.labels.effort).toBe('BUY');
    expect(buyWith.labels.response).toBe('WITH');
    expect(buyWith.labels.location).toBe('UPPER');

    const sellAgainst = buildCandleSpine(
      bar(
        2,
        112,
        [
          { price: 100, buy: 5, sell: 80 },
          { price: 110, buy: 5, sell: 10 },
        ],
        { open: 100 },
      ),
      5,
    );
    expect(sellAgainst.labels.effort).toBe('SELL');
    expect(sellAgainst.labels.response).toBe('AGAINST');
    expect(sellAgainst.labels.location).toBe('LOWER');

    const balanced = compactLabelsForSpine({
      polarity: 0.02,
      internalResponse: 1,
      effortCenter: 105,
      levels: [
        { price: 100 } as never,
        { price: 110 } as never,
      ],
    });
    expect(balanced.effort).toBe('BALANCED');
    expect(balanced.response).toBe('WEAK');
  });
});

describe('CERS evolution and caching', () => {
  it('distinguishes absolute drift from relative shape change', () => {
    const a = buildCandleSpine(
      bar(1, 101, [
        { price: 100, buy: 40, sell: 10 },
        { price: 101, buy: 10, sell: 40 },
      ]),
      2,
    );
    const bSameShapeHigher = buildCandleSpine(
      bar(2, 111, [
        { price: 110, buy: 40, sell: 10 },
        { price: 111, buy: 10, sell: 40 },
      ]),
      2,
    );
    const evo = compareSpines(a, bSameShapeHigher);
    expect(evo.sharedLevels).toBe(0);
    expect(evo.absoluteEffortDrift).toBeNull();
    expect(evo.relativeShapeDistance).toBeLessThan(0.05);

    const bDeformed = buildCandleSpine(
      bar(3, 101, [
        { price: 100, buy: 10, sell: 40 },
        { price: 101, buy: 40, sell: 10 },
      ]),
      2,
    );
    const deformed = compareSpines(a, bDeformed);
    expect(deformed.sharedLevels).toBe(2);
    expect(deformed.absoluteEffortDrift).toBeGreaterThan(0.5);
    expect(deformed.relativeShapeDistance).toBeGreaterThan(0.5);
  });

  it('uses prior ATR only and caches completed spines', () => {
    const history: CersBarLike[] = [];
    for (let i = 0; i < 20; i++) {
      history.push(
        bar(
          i * 60,
          100 + i * 0.1,
          [
            { price: 100 + i * 0.1, buy: 20 + i, sell: 15 },
            { price: 100.5 + i * 0.1, buy: 10, sell: 12 + (i % 3) },
          ],
          { open: 100, high: 101 + i * 0.1, low: 99 },
        ),
      );
    }
    const rows = annotateBarsWithCers(history, { lastIsLive: true });
    expect(rows).toHaveLength(20);
    expect(rows[0]!.spine.atr).toBeNull();
    expect(rows[10]!.spine.atr).not.toBeNull();
    expect(rows[19]!.spine.incomplete).toBe(true);
    expect(rows[18]!.spine.incomplete).toBe(false);
    expect(rows[5]!.spine.structuralResponse).not.toBeNull();
    expect(rows[0]!.spine.structuralResponse).toBeNull();

    const engine = new CersEngine();
    const first = engine.compute(history, { lastIsLive: true });
    const second = engine.compute(history, { lastIsLive: true });
    expect(second[10]!.spine).toBe(first[10]!.spine);
    expect(second[19]!.spine).not.toBe(first[19]!.spine);
  });
});
