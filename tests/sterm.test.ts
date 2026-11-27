import { describe, expect, it } from 'vitest';
import {
  MEM,
  StermEngine,
  alignLevels,
  computeTrend,
  stermPriorAtr,
  spatialRatio,
  transitionForecasts,
  type StermBar,
  type StermBarInput,
} from '../src/footprint/sterm.js';

function bar(time: number, o: number, h: number, l: number, c: number, levels: Array<[number, number, number]>): StermBarInput {
  return { time, open: o, high: h, low: l, close: c, levels: levels.map(([price, buy, sell]) => ({ price, buy, sell })) };
}

/** Random-walk synthetic series with a fixed seed. */
function synth(n: number, seed = 7): StermBarInput[] {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const out: StermBarInput[] = [];
  let px = 100;
  for (let i = 0; i < n; i++) {
    const o = px;
    const c = o + (rnd() - 0.5) * 2;
    const h = Math.max(o, c) + rnd();
    const l = Math.min(o, c) - rnd();
    const levels: Array<[number, number, number]> = [];
    for (let p = Math.ceil(l * 2) / 2; p <= h; p += 0.5) levels.push([p, rnd() * 100, rnd() * 100]);
    out.push(bar(i * 60, o, h, l, c, levels));
    px = c;
  }
  return out;
}

describe('§3 alignment', () => {
  it('merges levels by price row, not by array position', () => {
    const b = bar(0, 1, 1.3, 1, 1.2, [
      [1.0, 5, 1],
      [1.02, 1, 0],
      [1.2, 0, 3],
    ]);
    const rows = alignLevels(b, 0.1);
    expect(rows.get(10)).toEqual({ A: 6, B: 1 });
    expect(rows.get(12)).toEqual({ A: 0, B: 3 });
    expect(rows.has(11)).toBe(false); // unvisited ≠ zero delta
  });

  it('accepts the app Map form of levels', () => {
    const m = new Map([['1', { price: 1, buy: 2, sell: 1 }]]);
    const rows = alignLevels({ time: 0, open: 1, high: 1, low: 1, close: 1, levels: m }, 1);
    expect(rows.get(1)).toEqual({ A: 2, B: 1 });
  });
});

describe('ATR', () => {
  it('uses prior bars only', () => {
    const bars = [bar(0, 1, 2, 1, 1.5, []), bar(60, 1.5, 2.5, 1.5, 2, []), bar(120, 2, 100, 0, 50, [])];
    const a = stermPriorAtr(bars, 2, 14, 2)!;
    expect(a).toBeCloseTo(1, 6); // the huge bar 2 is excluded
  });
});

describe('§4 effort–response', () => {
  it('reports no U until enough past observations exist, then finite U', () => {
    const eng = new StermEngine({ minFitObs: 30 });
    const rows = eng.compute(synth(80), 0.5);
    expect(rows[0]!.levels.every((l) => l.U == null)).toBe(true);
    const late = rows[79]!.levels.filter((l) => l.U != null);
    expect(late.length).toBeGreaterThan(0);
    for (const l of late) expect(Number.isFinite(l.U)).toBe(true);
  });

  it('flags aggressive buying that closes well below the level as buy-absorption proxy', () => {
    const bars = synth(60);
    const last = bars[59]!;
    // Heavy buying at the high, close at the low.
    bars.push(bar(60 * 60, last.close, last.close + 2, last.close - 2, last.close - 2, [[last.close + 2, 5000, 10]]));
    const rows = new StermEngine({ minFitObs: 20 }).compute(bars, 0.5);
    const lv = rows[60]!.levels[0]!;
    expect(lv.E).toBeGreaterThan(0.9);
    expect(lv.U!).toBeLessThan(0);
    expect(lv.buyAbs).toBeGreaterThan(0);
    expect(lv.buyEff).toBe(0);
  });
});

describe('§5 spatial kernel', () => {
  it('ignores unvisited rows in both numerator and denominator', () => {
    const num = new Map([[0, 10], [4, -10]]);
    const den = new Map([[0, 10], [4, 10]]);
    const r = spatialRatio(num, den, 1, [0, 2, 4]);
    expect(r.get(0)!).toBeGreaterThan(0.9);
    expect(r.get(2)!).toBeCloseTo(0, 6);
    expect(r.get(4)!).toBeLessThan(-0.9);
  });
});

describe('§6 memory', () => {
  it('decays by exp(−λ) per candle and is retrieved on revisit', () => {
    const bars = [
      bar(0, 10, 10, 10, 10, [[10, 100, 0]]),
      bar(60, 20, 20, 20, 20, [[20, 1, 1]]),
      bar(120, 20, 20, 20, 20, [[20, 1, 1]]),
    ];
    const rows = new StermEngine({ decay: 0.5 }).compute(bars, 1);
    const at10 = rows[2]!.memory.get(10)!;
    expect(at10[MEM.visits]).toBeCloseTo(Math.exp(-1), 5);
    expect(at10[MEM.buy]).toBeGreaterThan(0);
    expect(at10[MEM.sell]).toBe(0);
  });

  it('weakens absorption memory when price closes through the level', () => {
    const eng = new StermEngine({ decay: 0, invalidateKeep: 0.5, invalidateAtr: 0.1, minAtrBars: 1 });
    const bars = [bar(0, 10, 11, 9, 10, []), bar(60, 10, 11, 9, 10, [])];
    const rows0 = eng.compute(bars, 1);
    // Inject a buy-absorption memory at row 10 and replay a break above.
    const mem = rows0[1]!.memory;
    expect(mem.size).toBe(0);
    const eng2 = new StermEngine({ decay: 0, invalidateKeep: 0.5, invalidateAtr: 0.1, minAtrBars: 1, minFitObs: 1 });
    const seq = [
      bar(0, 10, 11, 9, 10, [[10, 1, 1]]),
      bar(60, 10, 11, 9, 10, [[10, 1, 1]]),
      bar(120, 10, 12, 9, 9, [[12, 500, 1]]), // buyers at 12, close at 9 → buy-abs at 12
      bar(180, 9, 15, 9, 15, [[15, 1, 1]]), // closes far above 12
    ];
    const r = eng2.compute(seq, 1);
    const before = r[2]!.memory.get(12)![MEM.buyAbs]!;
    const after = r[3]!.memory.get(12)![MEM.buyAbs]!;
    expect(before).toBeGreaterThan(0);
    expect(after).toBeCloseTo(before * 0.5, 5);
  });
});

describe('incremental engine', () => {
  it('matches a full recompute and keeps the provisional bar out of committed state', () => {
    const bars = synth(120);
    const full = new StermEngine().compute(bars, 0.5);
    const inc = new StermEngine();
    inc.compute(bars.slice(0, 50), 0.5, { provisionalLast: true });
    inc.compute(bars.slice(0, 90), 0.5, { provisionalLast: true });
    const out = inc.compute(bars, 0.5);
    expect(out.length).toBe(120);
    for (const i of [10, 60, 119]) {
      const want = full[i]!.surprise;
      if (want == null) expect(out[i]!.surprise).toBeNull();
      else expect(out[i]!.surprise!).toBeCloseTo(want, 9);
      expect(out[i]!.memory.size).toBe(full[i]!.memory.size);
    }
  });

  it('recomputes when the bucket changes', () => {
    const eng = new StermEngine();
    const bars = synth(30);
    const a = eng.compute(bars, 0.5);
    const b = eng.compute(bars, 1);
    expect(a[29]!.levels.length).toBeGreaterThan(b[29]!.levels.length);
  });
});

describe('§8 sequential dynamics', () => {
  function rowsFor(effort: number[], response: number[]): StermBar[] {
    return effort.map((e, i) => ({
      time: i,
      atr: 1,
      levels: [],
      effort: e,
      response: response[i]!,
      surprise: 0,
      absBuy: 0,
      absSell: 0,
      effBuy: 0,
      effSell: 0,
      memory: new Map(),
      trend: null,
      provisional: false,
    }));
  }

  it('separates Scenario A (rising response) from B (falling) with the same endpoint', () => {
    const effort = [0.4, 0.4, 0.4, 0.4, 0.4, 0.4];
    const a = computeTrend(rowsFor(effort, [0.0, 0.1, 0.2, 0.3, 0.4, 0.5]), 5, 6)!;
    const b = computeTrend(rowsFor(effort, [1.0, 0.9, 0.8, 0.7, 0.6, 0.5]), 5, 6)!;
    expect(a.label).toBe('BUY EFF ↑');
    expect(b.label).toBe('BUY EFF ↓');
    expect(a.effSlope).toBeGreaterThan(0);
    expect(b.effSlope).toBeLessThan(0);
  });

  it('flags divergence when effort grows but response fades', () => {
    const t = computeTrend(rowsFor([0.1, 0.2, 0.3, 0.4, 0.5, 0.6], [0.6, 0.5, 0.4, 0.3, 0.2, 0.1]), 5, 6)!;
    expect(t.divergence).toBe(true);
    expect(t.label).toContain('DIV');
  });

  it('mirrors for sellers', () => {
    const t = computeTrend(rowsFor([-0.5, -0.5, -0.5, -0.5, -0.5, -0.5], [0, -0.2, -0.4, -0.6, -0.8, -1]), 5, 6)!;
    expect(t.label).toBe('SELL EFF ↑');
  });
});

describe('§9 transitions', () => {
  it('only counts completed transitions and scores against the base rate', () => {
    const s = ['A', 'B', 'A', 'B', 'A', 'B', 'A', 'B', 'A'];
    const f = transitionForecasts(s, { minObs: 1, smoothing: 0 });
    expect(f[0]!.top).toBeNull(); // nothing learned yet
    expect(f[8]!.top).toEqual({ state: 'B', p: 1 });
    expect(f[8]!.hitRate).toBe(1);
    expect(f[8]!.scored).toBeGreaterThan(0);
  });

  it('does not learn from the provisional last state', () => {
    const f = transitionForecasts(['A', 'B', 'A', 'C'], { minObs: 1, smoothing: 0, provisionalLast: true });
    // A→C (live) must not be counted: from A we have only seen A→B.
    expect(f[3]!.state).toBe('C');
    expect(f[2]!.top).toEqual({ state: 'B', p: 1 });
    expect(f[3]!.n).toBe(0);
  });
});
