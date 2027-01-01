import { describe, expect, it } from 'vitest';
import {
  AGREEMENT_DEFAULTS,
  AgreementTracker,
  analyzeAgreement,
  boxState,
  boxTransitions,
  nextMarketState,
  resolveAgreementConfig,
  resolvePending,
  stateBoxes,
  stateMigration,
  stateStrength,
  type AgreementBar,
  type AgreementCandle,
  type AgreementPattern,
  type AgreementPatternId,
  type PendingUnresolved,
} from '../src/footprint/agreement-migration.js';
import { resolveDisagreementConfig } from '../src/footprint/disagreement.js';

const DIS = resolveDisagreementConfig({ boxSize: 1, tickSize: 1 });
const CFG = resolveAgreementConfig({ disagreement: { boxSize: 1, tickSize: 1 } });

type Lv = { price: number; buy: number; sell: number };

function bar(time: number, open: number, close: number, levels: Lv[], hi?: number, lo?: number): AgreementBar {
  const prices = levels.map((l) => l.price);
  return { time, open, close, high: hi ?? Math.max(open, close, ...prices), low: lo ?? Math.min(open, close, ...prices), levels };
}

describe('§1 state classification (box [99.5, 100.5])', () => {
  it.each([
    [+5, 101, 'BA'],
    [-5, 99, 'SA'],
    [+5, 99, 'BD'],
    [-5, 101, 'SD'],
    [+5, 100, 'UB'],
    [-5, 100, 'US'],
    [0, 101, 'BAL'],
    [0, 100, 'BAL'],
    [+5, 100.5, 'UB'], // boundaries are inside
    [-5, 99.5, 'US'],
  ] as const)('D=%s close=%s → %s', (d, close, want) => {
    expect(boxState(d, close, 99.5, 100.5)).toBe(want);
  });

  it('empty and invalid boxes are excluded', () => {
    const { boxes, skipped } = stateBoxes({ open: 100, close: 101, levels: [
      { price: 100, buy: 0, sell: 0 },
      { price: 101, buy: -1, sell: 2 },
      { price: 102, buy: 3, sell: 1 },
    ] }, DIS);
    expect(boxes).toHaveLength(1);
    expect(skipped).toBe(2);
  });
});

describe('§2 / §3 strength, ratios, balances, centres', () => {
  // close 101: 103/102 above close → BD/… ; 100 below → BA/SA; 101 inside
  const levels: Lv[] = [
    { price: 103, buy: 50, sell: 10 }, // D +40, C<L → BD
    { price: 102, buy: 0, sell: 30 },  // D −30, C<L → SA
    { price: 101, buy: 20, sell: 5 },  // D +15, inside → UB
    { price: 100, buy: 60, sell: 0 },  // D +60, C>H → BA
    { price: 99, buy: 0, sell: 25 },   // D −25, C>H → SD
    { price: 98, buy: 10, sell: 10 },  // BAL
  ];
  const { boxes } = stateBoxes({ open: 100, close: 101, levels }, DIS);
  const s = stateStrength(boxes);

  it('Σ|D| per state and TotalEffort', () => {
    expect(s.strength).toEqual({ BA: 60, SA: 30, BD: 40, SD: 25, UB: 15, US: 0, BAL: 0 });
    expect(s.totalEffort).toBe(170);
    expect(s.candleDelta).toBe(60);
  });

  it('ratios and balances', () => {
    expect(s.ratio.BA).toBeCloseTo(60 / 170, 12);
    expect(s.agreementBalance).toBeCloseTo((60 - 30) / 170, 12);
    expect(s.disagreementBalance).toBeCloseTo((25 - 40) / 170, 12);
    expect(s.unresolvedBalance).toBeCloseTo(15 / 170, 12);
  });

  it('centres use only their own boxes; missing state → null, never 0', () => {
    expect(s.centers.BA).toBe(100);
    expect(s.centers.BD).toBe(103);
    expect(s.centers.US).toBeNull();
  });

  it('no effort → null ratios', () => {
    const z = stateStrength([]);
    expect(z.ratio.BA).toBeNull();
    expect(z.agreementBalance).toBeNull();
  });
});

function candleStub(over: Partial<AgreementCandle>): AgreementCandle {
  const base = analyzeAgreement([bar(0, 100, 100, [{ price: 100, buy: 1, sell: 1 }])], { config: CFG })[0]!;
  return { ...base, ...over } as AgreementCandle;
}

describe('§4 migration', () => {
  const ratio = (ba: number | null) => ({ BA: ba, SA: null, BD: null, SD: null, UB: null, US: null, BAL: null });
  const centers = (ba: number | null) => ({ BA: ba, SA: null, BD: null, SD: null, UB: null, US: null });
  const mk = (ba: number | null, r: number | null = 0.5) => candleStub({ centers: centers(ba), ratio: ratio(ba == null ? null : r), tick: 1, atr: 2 });

  it('up / down / stationary with tick and ATR normalization', () => {
    const up = stateMigration(mk(103), mk(100), 'BA', CFG);
    expect(up.kind).toBe('UP');
    expect(up.ticks).toBe(3);
    expect(up.atr).toBe(1.5);
    expect(stateMigration(mk(97), mk(100), 'BA', CFG).kind).toBe('DOWN');
    expect(stateMigration(mk(101), mk(100), 'BA', CFG).kind).toBe('STATIONARY');
  });

  it('emerging / disappearing / absent never compute a migration between missing states', () => {
    const e = stateMigration(mk(100), mk(null), 'BA', CFG);
    expect(e.kind).toBe('EMERGING');
    expect(e.raw).toBeNull();
    expect(stateMigration(mk(null), mk(100), 'BA', CFG).kind).toBe('DISAPPEARING');
    expect(stateMigration(mk(null), mk(null), 'BA', CFG).kind).toBe('ABSENT');
    // below presenceMin counts as missing
    expect(stateMigration(mk(105, 0.01), mk(100), 'BA', CFG).kind).toBe('DISAPPEARING');
  });

  it('direction change against the last non-stationary move', () => {
    const prev = mk(100);
    prev.migration = { ...prev.migration, BA: { raw: 3, ticks: 3, atr: 1.5, kind: 'UP', directionChange: false } };
    expect(stateMigration(mk(96), prev, 'BA', CFG).directionChange).toBe(true);
  });
});

describe('§5 transitions by price overlap, not row index', () => {
  const mkC = (close: number, levels: Lv[], boxSize = 1) => {
    const dis = resolveDisagreementConfig({ boxSize, tickSize: 1 });
    const { boxes } = stateBoxes({ open: close, close, levels }, dis);
    const s = stateStrength(boxes);
    return { boxes, close, totalEffort: s.totalEffort, tick: 1, transitions: [] as never[] };
  };

  it('SD → BA at the same price zone', () => {
    const prev = mkC(101, [{ price: 100, buy: 0, sell: 50 }]); // SD
    const cur = mkC(102, [{ price: 100, buy: 60, sell: 0 }, { price: 110, buy: 5, sell: 0 }]); // BA + far box
    const { transitions, newTerritory } = boxTransitions(cur, prev, CFG);
    expect(transitions).toHaveLength(1);
    const t = transitions[0]!;
    expect(t.label).toBe('SD→BA');
    expect(t.samePrice).toBe(true);
    expect(t.prevDelta).toBe(-50);
    expect(t.delta).toBe(60);
    expect(t.effortChange).toBe(10);
    expect(t.closeChange).toBe(1);
    expect(t.overlap).toBe(1);
    expect(t.meaningful).toBe(true);
    expect(newTerritory.map((b) => b.price)).toEqual([110]);
  });

  it('matches across different box grids by overlap (changed aggregation)', () => {
    const prev = mkC(98, [{ price: 100.5, buy: 40, sell: 0 }], 2); // box [99.5, 101.5], BD
    const cur = mkC(97, [{ price: 101, buy: 0, sell: 30 }]); // box [100.5, 101.5], SA
    const { transitions } = boxTransitions(cur, prev, CFG);
    expect(transitions[0]?.label).toBe('BD→SA');
    expect(transitions[0]?.samePrice).toBe(false);
  });

  it('boxes with no overlapping previous box are new territory, not a transition', () => {
    const prev = mkC(101, [{ price: 100, buy: 10, sell: 0 }]);
    const cur = mkC(106, [{ price: 105, buy: 10, sell: 0 }]);
    const r = boxTransitions(cur, prev, CFG);
    expect(r.transitions).toHaveLength(0);
    expect(r.newTerritory).toHaveLength(1);
  });

  it('consecutive count grows while the zone keeps its state', () => {
    const bars = [
      bar(0, 100, 102, [{ price: 100, buy: 10, sell: 0 }]),
      bar(1, 102, 102, [{ price: 100, buy: 10, sell: 0 }]),
      bar(2, 102, 103, [{ price: 100, buy: 10, sell: 0 }]),
    ];
    const rows = analyzeAgreement(bars, { config: CFG });
    expect(rows[1]!.transitions[0]!.label).toBe('BA→BA');
    expect(rows[1]!.transitions[0]!.consecutive).toBe(2);
    expect(rows[2]!.transitions[0]!.consecutive).toBe(3);
  });
});

describe('§6 unresolved memory', () => {
  const ub: PendingUnresolved = { originTime: 0, low: 99.5, high: 100.5, delta: 10, volume: 30, direction: 1, state: 'UB', elapsed: 0 };
  const us: PendingUnresolved = { ...ub, delta: -10, direction: -1, state: 'US' };

  it.each([
    [ub, 101, 'DELAYED_BA'],
    [ub, 99, 'DELAYED_BD'],
    [us, 99, 'DELAYED_SA'],
    [us, 101, 'DELAYED_SD'],
  ] as const)('%s close %s → %s', (p, close, want) => {
    const r = resolvePending([p], close, 7, 10);
    expect(r.resolutions[0]!.resolution).toBe(want);
    expect(r.resolutions[0]!.resolvedTime).toBe(7);
    expect(r.resolutions[0]!.elapsed).toBe(1);
    expect(r.resolutions[0]!.state).toBe(p.state); // original classification kept
  });

  it('inside stays pending; expiry after the window', () => {
    let pending = [ub];
    for (let k = 1; k < 3; k++) {
      const r = resolvePending(pending, 100, k, 3);
      expect(r.resolutions).toHaveLength(0);
      pending = r.stillPending;
    }
    const r = resolvePending(pending, 100, 3, 3);
    expect(r.resolutions[0]!.resolution).toBe('EXPIRED');
    expect(ub.elapsed).toBe(0); // original object never mutated
  });

  it('through the series: first exit resolves, stats accumulate', () => {
    const bars = [
      bar(0, 100, 100, [{ price: 100, buy: 20, sell: 5 }]),   // UB at [99.5,100.5]
      bar(1, 100, 100.2, [{ price: 100, buy: 1, sell: 1 }]),  // inside → pending
      bar(2, 100.2, 102, [{ price: 102, buy: 1, sell: 1 }]),  // above → DELAYED_BA
      bar(3, 102, 98, [{ price: 98, buy: 1, sell: 1 }]),      // already resolved, no second event
    ];
    const rows = analyzeAgreement(bars, { config: CFG });
    expect(rows[0]!.pending).toHaveLength(1);
    expect(rows[1]!.resolutions).toHaveLength(0);
    expect(rows[2]!.resolutions.map((r) => r.resolution)).toEqual(['DELAYED_BA']);
    expect(rows[2]!.resolutions[0]!.originTime).toBe(0);
    expect(rows[3]!.resolutions).toHaveLength(0);
    const st = rows[3]!.unresolvedStats!;
    expect(st.created).toBe(1);
    expect(st.resolved).toBe(1);
    expect(st.delayedBA).toBe(1);
    expect(st.avgResolutionCandles).toBe(2);
    expect(st.resolutionRate).toBe(1);
    expect(st.delayedAgreementEffort).toBe(15);
  });
});

describe('§7 / §8 patterns and state machine', () => {
  function rising(n: number, start = 0): AgreementBar[] {
    const out: AgreementBar[] = [];
    let px = 100;
    for (let k = 0; k < n; k++) {
      const o = px;
      px += 2;
      // buying below the close each candle: BA migrating up
      out.push(bar(start + k, o, px, [{ price: o, buy: 50 + k, sell: 5 }, { price: o + 1, buy: 40, sell: 10 }]));
    }
    return out;
  }

  it('a clean rising sequence gives bullish continuation and a bullish state', () => {
    const rows = analyzeAgreement(rising(14), { config: CFG });
    const last = rows[rows.length - 1]!;
    const a = last.patterns!.A.windows[5]!;
    expect(a.conditions.find((c) => c.id === 'migration')?.status).toBe('MATCH');
    expect(a.conditions.find((c) => c.id === 'territory')?.status).toBe('MATCH');
    expect(['PERSISTENT', 'STRENGTHENING']).toContain(a.state);
    expect(last.machine!.state).toBe('BULLISH_CONTINUATION');
    expect(last.machine!.duration).toBeGreaterThan(1);
    expect(last.migration.BA.kind).toBe('UP');
  });

  it('insufficient history → INSUFFICIENT_DATA', () => {
    const rows = analyzeAgreement(rising(3), { config: CFG });
    expect(rows[2]!.machine!.state).toBe('INSUFFICIENT_DATA');
    expect(rows[2]!.windows![10]).toBeNull();
  });

  const pat = (states: Partial<Record<AgreementPatternId, string>>): Record<AgreementPatternId, AgreementPattern> => {
    const out = {} as Record<AgreementPatternId, AgreementPattern>;
    for (const id of ['A', 'B', 'C', 'D', 'E', 'F', 'G'] as AgreementPatternId[]) {
      out[id] = { id, name: id, windows: { 5: { window: 5, conditions: [], matching: 0, contradicting: 0, evaluable: 4, matchingCandles: 0, validCandles: 5, persistence: 0, run: 0, state: (states[id] ?? 'NONE') as never, previousState: null } } };
    }
    return out;
  };

  it('machine: conflicting, weakening, emerging, unresolved, transitions and duration', () => {
    expect(nextMarketState(pat({ A: 'PERSISTENT', B: 'EMERGING' }), 5, null).state).toBe('CONFLICTING');
    expect(nextMarketState(pat({ A: 'PERSISTENT', E: 'EMERGING' }), 5, null).state).toBe('BULLISH_WEAKENING');
    expect(nextMarketState(pat({ C: 'EMERGING' }), 5, null).state).toBe('BULLISH_EMERGING');
    expect(nextMarketState(pat({ D: 'EMERGING' }), 5, null).state).toBe('BEARISH_EMERGING');
    expect(nextMarketState(pat({ G: 'PERSISTENT' }), 5, null).state).toBe('UNRESOLVED');
    const p1 = nextMarketState(pat({ B: 'PERSISTENT' }), 5, null);
    expect(p1.state).toBe('BEARISH_CONTINUATION');
    const p2 = nextMarketState(pat({ B: 'PERSISTENT' }), 5, p1);
    expect(p2.duration).toBe(2);
    const p3 = nextMarketState(pat({ F: 'EMERGING' }), 5, p2);
    expect(p3.state).toBe('BEARISH_WEAKENING');
    expect(p3.previous).toBe('BEARISH_CONTINUATION');
    expect(p3.reason).toMatch(/BEARISH_CONTINUATION → BEARISH_WEAKENING/);
    // direct transition allowed
    expect(nextMarketState(pat({ A: 'PERSISTENT' }), 5, p2).state).toBe('BULLISH_CONTINUATION');
  });
});

describe('live vs completed, missing data, no repaint, no leakage', () => {
  const series = (): AgreementBar[] => {
    const out: AgreementBar[] = [];
    let px = 100;
    for (let k = 0; k < 20; k++) {
      const o = px;
      px += k % 3 === 0 ? -1.5 : 1;
      out.push(bar(k, o, px, [{ price: Math.round(o), buy: 30 + (k % 4) * 5, sell: 20 }, { price: Math.round(px), buy: 10, sell: 25 }]));
    }
    return out;
  };

  it('forming candle is provisional with no memory, patterns or state', () => {
    const rows = analyzeAgreement(series(), { config: CFG, lastIsLive: true, liveClose: 120 });
    const live = rows[rows.length - 1]!;
    expect(live.provisional).toBe(true);
    expect(live.patterns).toBeNull();
    expect(live.machine).toBeNull();
    expect(live.resolutions).toHaveLength(0);
    expect(live.close).toBe(120);
  });

  it('appending future candles never changes earlier completed candles', () => {
    const b = series();
    const short = analyzeAgreement(b.slice(0, 12), { config: CFG });
    const long = analyzeAgreement(b, { config: CFG });
    for (let i = 0; i < 12; i++) expect(JSON.stringify(long[i])).toBe(JSON.stringify(short[i]));
  });

  it('tracker keeps completed objects frozen; a correction rebuilds from there', () => {
    const b = series();
    const t = new AgreementTracker(CFG);
    const a = t.update(b);
    const again = t.update(b);
    expect(again[7]).toBe(a[7]);
    const fixed = [...b];
    fixed[9] = bar(9, fixed[9]!.open, fixed[9]!.close + 3, [{ price: 100, buy: 500, sell: 1 }]);
    const c = t.update(fixed);
    expect(c[8]).toBe(a[8]);
    expect(c[9]).not.toBe(a[9]);
    expect(JSON.stringify(c)).toBe(JSON.stringify(analyzeAgreement(fixed, { config: CFG })));
  });

  it('empty and one-level candles do not throw', () => {
    const rows = analyzeAgreement([bar(0, 100, 100, []), bar(1, 100, 101, [{ price: 100, buy: 5, sell: 0 }])], { config: CFG });
    expect(rows[0]!.totalEffort).toBe(0);
    expect(rows[0]!.centers.BA).toBeNull();
    expect(rows[1]!.migration.BA.kind).toBe('EMERGING');
  });

  it('defaults resolve', () => {
    expect(resolveAgreementConfig().primaryWindow).toBe(AGREEMENT_DEFAULTS.primaryWindow);
  });
});
