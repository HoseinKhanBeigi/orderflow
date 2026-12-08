import { describe, expect, it } from 'vitest';
import {
  barBattleVerdict,
  barEntryRead,
  bookMarks,
  couldntMarks,
  decideEntry,
  entryMarks,
  levelMarks,
  swingPoints,
  swingStructure,
  trapMarks,
  type EntryBar,
  type EntryRead,
} from '../src/entry-signal/index.js';
import { annotateDeltaProgress } from '../src/footprint/delta-progress.js';

function read(over: Partial<EntryRead> = {}): EntryRead {
  const base: EntryRead = {
    chip: 'PAIR',
    upside: 'CONTESTED',
    downside: 'CONTESTED',
    prog: 0,
    absProg: 0,
    strength: 'NORMAL',
    deltaSide: 'NONE',
    highDelta: false,
    hunt: null,
    agg: null,
    pas: null,
    askRepl: null,
    bidRepl: null,
    delta: null,
    close: null,
    high: null,
    low: null,
    atFloor: false,
    atCeiling: false,
    failDown: false,
    failUp: false,
    effortResponse: 'UNAVAILABLE',
    responseEffort: 'UNAVAILABLE',
  };
  const out = { ...base, ...over };
  if (over.prog !== undefined && over.absProg === undefined) out.absProg = over.prog == null ? null : Math.abs(over.prog);
  if (over.strength && over.highDelta === undefined) out.highDelta = over.strength === 'STRONG' || over.strength === 'EXTREME';
  return out;
}

/** Six-candle setup. The state reads these before the signal candle. */
function sideTries(side: 'BUY' | 'SELL', n: number, over: Partial<EntryRead> = {}): EntryRead[] {
  return Array.from({ length: n }, () => read({ deltaSide: side, ...over }));
}

/** Closed high in range: upside BUYERS_WIN, downside BIDS_HOLD. */
const closedHigh = { upside: 'BUYERS_WIN', downside: 'BIDS_HOLD' } as const;
/** Closed low in range: upside ASKS_HOLD, downside SELLERS_WIN. */
const closedLow = { upside: 'ASKS_HOLD', downside: 'SELLERS_WIN' } as const;

describe('swing structure', () => {
  /** One candle per value, 0.4 tall around it. */
  const path = (mids: number[]) => mids.map((m) => ({ high: m + 0.2, low: m - 0.2, close: m }));

  it('higher highs and higher lows are UP', () => {
    // lows at 10, 11 / highs at 13, 14
    expect(swingStructure(path([12, 11, 10, 11, 12, 13, 12, 11, 12, 13, 14, 13, 12.5]))).toBe('UP');
  });

  it('lower highs and lower lows are DOWN', () => {
    expect(swingStructure(path([12, 13, 14, 13, 12, 11, 12, 13, 12, 11, 10, 11, 11.5]))).toBe('DOWN');
  });

  it('a straight line has no swing points, so it is RANGE', () => {
    expect(swingStructure(path(Array.from({ length: 20 }, (_, i) => 10 - i * 0.1)))).toBe('RANGE');
  });

  it('a close back through the last swing low ends UP', () => {
    // Same UP path, then the close drops under the last swing low (11 − 0.2).
    expect(swingStructure(path([12, 11, 10, 11, 12, 13, 12, 11, 12, 13, 14, 13, 12, 10.5]))).toBe('RANGE');
  });

  it('a swing point is not used until the candles to its right have closed', () => {
    // The last low (index 9) has only one candle after it, so it is not a swing low yet.
    const { lows } = swingPoints(path([12, 11, 10, 11, 12, 13, 12, 11, 10.5, 9, 9.5]));
    expect(lows.map((p) => p.index)).toEqual([2]);
  });
});

describe('barBattleVerdict', () => {
  it('reads the close position in range', () => {
    const top = barBattleVerdict({ time: 0, open: 100, high: 110, low: 100, close: 109, totalBuy: 70, totalSell: 30 })!;
    expect(top.up.outcome).toBe('BUYERS_WIN');
    expect(top.down.outcome).toBe('BIDS_HOLD');
    expect(top.stronger).toBe('UP');

    const mid = barBattleVerdict({ time: 0, open: 100, high: 110, low: 100, close: 105, totalBuy: 51, totalSell: 49 })!;
    expect(mid.up.outcome).toBe('CONTESTED');
    expect(mid.stronger).toBe('EVEN');
  });

  it('returns null with no volume', () => {
    expect(barBattleVerdict({ time: 0, open: 1, high: 1, low: 1, close: 1 })).toBeNull();
  });
});

describe('decideEntry E/R HIGH + R/E LOW', () => {
  const er = { effortResponse: 'HIGH', responseEffort: 'LOW' } as const;

  it('sets the sell when normal resistance meets E/R HIGH and R/E LOW', () => {
    const cur = read({ ...er, deltaSide: 'BUY', strength: 'STRONG', high: 110, low: 100, close: 105 });
    expect(decideEntry(cur, null, [], null)).toEqual({ side: 'sell', state: 1 });
  });

  it('sets the buy when strong resistance meets E/R HIGH and R/E LOW', () => {
    const cur = read({ ...er, deltaSide: 'BUY', strength: 'STRONG', high: 110, low: 100, close: 102 });
    expect(decideEntry(cur, null, [], null)).toEqual({ side: 'buy', state: 1 });
  });

  it('sets the buy when the book is support instead of normal resistance', () => {
    const cur = read({ ...er, deltaSide: 'SELL', strength: 'NORMAL', high: 110, low: 100, close: 105 });
    expect(decideEntry(cur, null, [], null)).toEqual({ side: 'buy', state: 1 });
  });

  it('sets the buy when resistance is only weak', () => {
    const cur = read({ ...er, deltaSide: 'BUY', strength: 'WEAK', high: 110, low: 100, close: 102 });
    expect(decideEntry(cur, null, [], null)).toEqual({ side: 'buy', state: 1 });
  });

  it('stays quiet when E/R is not HIGH', () => {
    const cur = read({ deltaSide: 'BUY', strength: 'STRONG', effortResponse: 'NORMAL', responseEffort: 'LOW', high: 110, low: 100, close: 105 });
    expect(decideEntry(cur, null, [], null)).toBeNull();
  });

  it('stays quiet when R/E is not LOW', () => {
    const cur = read({ deltaSide: 'BUY', strength: 'STRONG', effortResponse: 'HIGH', responseEffort: 'NORMAL', high: 110, low: 100, close: 105 });
    expect(decideEntry(cur, null, [], null)).toBeNull();
  });
});

function syntheticBars(n: number, seed = 7): EntryBar[] {
  let s = seed;
  const rnd = () => {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    return s / 2 ** 31;
  };
  const bars: EntryBar[] = [];
  let price = 100;
  for (let i = 0; i < n; i++) {
    const open = price;
    const move = (rnd() - 0.5) * 2;
    const close = open + move;
    const high = Math.max(open, close) + rnd() * 0.8;
    const low = Math.min(open, close) - rnd() * 0.8;
    const vol = 1000 + rnd() * 4000 * (rnd() < 0.1 ? 4 : 1);
    const buyShare = Math.min(0.95, Math.max(0.05, 0.5 + move * 0.25 + (rnd() - 0.5) * 0.4));
    bars.push({ time: i * 900, open, high, low, close, totalBuy: vol * buyShare, totalSell: vol * (1 - buyShare) });
    price = close;
  }
  return bars;
}

describe('floor, ceiling, and failure', () => {
  it('marks the second defense of a low as the floor, and a break that closes back as fail down', () => {
    const held = (time: number): EntryBar => ({
      time, open: 104, high: 110, low: 100, close: 108, totalBuy: 60, totalSell: 40,
    });
    const bars = [0, 1, 2, 3, 4, 5].map(held);
    const progress = bars.map(() => ({ deltaSide: 'BUY' as const, deltaStrengthState: 'NORMAL', directionalProgressATR: 0.2 }));
    const floor = barEntryRead(bars, 5, progress);
    expect(floor.atFloor).toBe(true);
    expect(floor.failDown).toBe(false);
    const broken = [...bars, { time: 6, open: 104, high: 109, low: 97, close: 106, totalBuy: 55, totalSell: 45 }];
    const brokeProgress = [...progress, progress[0]!];
    const fail = barEntryRead(broken, 6, brokeProgress);
    expect(fail.failDown).toBe(true);
    expect(levelMarks(broken, null, brokeProgress).get(6)?.short).toBe('FAIL ↓');
  });

  it('does not call the first touch of a low a floor', () => {
    const bars = [0, 1, 2, 3, 4].map((time) => ({
      time, open: 100 + time, high: 112 + time, low: 100 + time, close: 108 + time, totalBuy: 50, totalSell: 50,
    }));
    const progress = bars.map(() => ({ deltaSide: 'BUY' as const, deltaStrengthState: 'NORMAL', directionalProgressATR: 0.3 }));
    expect(barEntryRead(bars, 4, progress).atFloor).toBe(false);
  });
});

describe('sell trap and buy trap', () => {
  function leg(time: number, close: number, lowClose: boolean): EntryBar {
    return {
      time,
      open: close,
      high: lowClose ? close + 0.016 : close + 0.004,
      low: lowClose ? close - 0.004 : close - 0.016,
      close,
      totalBuy: lowClose ? 40 : 70,
      totalSell: lowClose ? 60 : 30,
    };
  }

  it('labels S TRAP when a downtrend takes the prior low and closes back up', () => {
    const closes = [3.55, 3.53, 3.51, 3.49, 3.47, 3.45];
    const bars = closes.map((close, i) => leg(i, close, true));
    bars.push({ time: 6, open: 3.44, high: 3.47, low: 3.42, close: 3.462, totalBuy: 70, totalSell: 30 });
    const progress = bars.map(() => ({ deltaSide: 'SELL' as const, deltaStrengthState: 'NORMAL', directionalProgressATR: 0.4 }));
    const marks = trapMarks(bars, null, progress);
    expect(marks.get(6)?.short).toBe('S TRAP');
    expect(marks.has(5)).toBe(false);
  });

  it('does not label a low sweep that is not a downtrend', () => {
    const closes = [3.45, 3.47, 3.49, 3.51, 3.53, 3.55];
    const bars = closes.map((close, i) => leg(i, close, false));
    bars.push({ time: 6, open: 3.54, high: 3.57, low: 3.4, close: 3.56, totalBuy: 30, totalSell: 70 });
    const progress = bars.map(() => ({ deltaSide: 'BUY' as const, deltaStrengthState: 'NORMAL', directionalProgressATR: 0.5 }));
    expect(trapMarks(bars, null, progress).size).toBe(0);
  });

  it('labels B TRAP when an uptrend takes the prior high and closes back down', () => {
    const closes = [3.45, 3.47, 3.49, 3.51, 3.53, 3.55];
    const bars = closes.map((close, i) => leg(i, close, false));
    bars.push({ time: 6, open: 3.56, high: 3.6, low: 3.53, close: 3.542, totalBuy: 30, totalSell: 70 });
    const progress = bars.map(() => ({ deltaSide: 'BUY' as const, deltaStrengthState: 'NORMAL', directionalProgressATR: 0.5 }));
    expect(trapMarks(bars, null, progress).get(6)?.short).toBe('B TRAP');
  });
});

describe("sellers can't and buyers can't", () => {
  function downBar(time: number, close: number, highClose: boolean): EntryBar {
    return {
      time,
      open: close + 0.01,
      high: highClose ? close + 0.004 : close + 0.02,
      low: highClose ? close - 0.02 : close - 0.004,
      close,
      totalBuy: highClose ? 70 : 40,
      totalSell: highClose ? 30 : 60,
    };
  }

  it("labels sellers can't on the close that comes back up, and not on the next one", () => {
    const closes = [3.55, 3.54, 3.53, 3.52, 3.51, 3.5, 3.505, 3.51];
    const bars = closes.map((close, i) => downBar(i, close, i >= 6));
    const marks = couldntMarks(bars, null, bars.map(() => ({ deltaSide: 'SELL', deltaStrengthState: 'WEAK', directionalProgressATR: 0.2 })));
    expect(marks.get(6)?.text).toBe("SELLERS CAN'T");
    expect(marks.has(7)).toBe(false);
    expect(marks.has(5)).toBe(false);
  });

  it("does not label sellers can't when the close is still lower, even if it finished off the low", () => {
    const closes = [3.55, 3.54, 3.53, 3.52, 3.51, 3.5, 3.48];
    const bars = closes.map((close, i) => downBar(i, close, i === 6));
    const marks = couldntMarks(bars, null, bars.map(() => ({ deltaSide: 'SELL', deltaStrengthState: 'WEAK', directionalProgressATR: 0.2 })));
    expect(marks.has(6)).toBe(false);
  });

  it("does not label sellers can't while the close is still falling", () => {
    const closes = [3.55, 3.54, 3.53, 3.52, 3.51, 3.5, 3.49];
    const bars = closes.map((close, i) => downBar(i, close, false));
    const marks = couldntMarks(bars, null, bars.map(() => ({ deltaSide: 'SELL', deltaStrengthState: 'NORMAL', directionalProgressATR: 0.6 })));
    expect(marks.size).toBe(0);
  });

  it("labels buyers can't when buy effort does not reach a higher response", () => {
    const upBar = (time: number, close: number, lowClose: boolean): EntryBar => ({
      time,
      open: close - 0.01,
      high: lowClose ? close + 0.02 : close + 0.004,
      low: lowClose ? close - 0.004 : close - 0.02,
      close,
      totalBuy: lowClose ? 30 : 70,
      totalSell: lowClose ? 70 : 30,
    });
    const closes = [3.5, 3.51, 3.52, 3.53, 3.54, 3.55, 3.545];
    const bars = closes.map((close, i) => upBar(i, close, i === 6));
    const marks = couldntMarks(bars, null, bars.map((_, i) => ({
      deltaSide: 'BUY' as const,
      deltaStrengthState: 'NORMAL' as const,
      directionalProgressATR: i === 6 ? 0.2 : 0.6,
    })));
    expect(marks.get(6)?.text).toBe("BUYERS CAN'T");
  });

  it("does not label buyers can't when that effort already reached a real response", () => {
    const upBar = (time: number, close: number, lowClose: boolean): EntryBar => ({
      time,
      open: close - 0.01,
      high: lowClose ? close + 0.02 : close + 0.004,
      low: lowClose ? close - 0.004 : close - 0.02,
      close,
      totalBuy: lowClose ? 30 : 70,
      totalSell: lowClose ? 70 : 30,
    });
    const closes = [3.5, 3.51, 3.52, 3.53, 3.54, 3.55, 3.545];
    const bars = closes.map((close, i) => upBar(i, close, i === 6));
    const marks = couldntMarks(bars, null, bars.map(() => ({ deltaSide: 'BUY' as const, deltaStrengthState: 'NORMAL' as const, directionalProgressATR: 0.6 })));
    expect(marks.has(6)).toBe(false);
  });

  it("does not label sellers can't when the effort on that candle is buying", () => {
    const closes = [3.55, 3.54, 3.53, 3.52, 3.51, 3.5, 3.505];
    const bars = closes.map((close, i) => downBar(i, close, i === 6));
    const marks = couldntMarks(bars, null, bars.map((_, i) => ({
      deltaSide: (i === 6 ? 'BUY' : 'SELL') as 'BUY' | 'SELL',
      deltaStrengthState: 'WEAK' as const,
      directionalProgressATR: 0.2,
    })));
    expect(marks.has(6)).toBe(false);
  });

  it('skips the live candle', () => {
    const closes = [3.55, 3.54, 3.53, 3.52, 3.51, 3.5, 3.505];
    const bars = closes.map((close, i) => downBar(i, close, i === 6));
    const marks = couldntMarks(bars, 6, bars.map(() => ({ deltaSide: 'SELL', deltaStrengthState: 'WEAK', directionalProgressATR: 0.2 })));
    expect(marks.has(6)).toBe(false);
  });
});

describe('support and resistance grades', () => {
  function heldBid(time: number, close: number): EntryBar {
    return {
      time,
      open: close,
      high: close + 0.004,
      low: close - 0.02,
      close,
      totalBuy: 30,
      totalSell: 70,
    };
  }

  function heldAsk(time: number, close: number): EntryBar {
    return {
      time,
      open: close,
      high: close + 0.02,
      low: close - 0.004,
      close,
      totalBuy: 70,
      totalSell: 30,
    };
  }

  function mid(time: number, close: number, buy: number): EntryBar {
    return {
      time,
      open: close,
      high: close + 0.01,
      low: close - 0.01,
      close,
      totalBuy: buy,
      totalSell: 100 - buy,
    };
  }

  it('grades a high close on strong sell effort as strong support', () => {
    const bars = [heldBid(0, 3.5)];
    const marks = bookMarks(bars, null, [{ deltaSide: 'SELL', deltaStrengthState: 'STRONG', directionalProgressATR: 0.2 }]);
    expect(marks.get(0)?.text).toBe('STRONG SUP');
  });

  it('caps a high close at normal support when the sell effort is only normal', () => {
    const bars = [heldBid(0, 3.5)];
    const marks = bookMarks(bars, null, [{ deltaSide: 'SELL', deltaStrengthState: 'NORMAL', directionalProgressATR: 0.2 }]);
    expect(marks.get(0)?.text).toBe('NORM SUP');
  });

  it('keeps weak sell effort at weak support even when the close is high', () => {
    const bars = [heldBid(0, 3.5)];
    const marks = bookMarks(bars, null, [{ deltaSide: 'SELL', deltaStrengthState: 'WEAK', directionalProgressATR: 0.2 }]);
    expect(marks.get(0)?.text).toBe('WEAK SUP');
  });

  it('grades a low close on strong sell effort as weak support', () => {
    const bars = [heldAsk(0, 3.5)];
    const marks = bookMarks(bars, null, [{ deltaSide: 'SELL', deltaStrengthState: 'EXTREME', directionalProgressATR: 0.8 }]);
    expect(marks.get(0)?.text).toBe('WEAK SUP');
  });

  it('grades a low close on strong buy effort as strong resistance', () => {
    const bars = [heldAsk(0, 3.55)];
    const marks = bookMarks(bars, null, [{ deltaSide: 'BUY', deltaStrengthState: 'STRONG', directionalProgressATR: 0.6 }]);
    expect(marks.get(0)?.text).toBe('STRONG RES');
  });

  it('grades a mid close on buy effort as normal resistance', () => {
    const bars = [mid(0, 3.5, 70)];
    const marks = bookMarks(bars, null, [{ deltaSide: 'BUY', deltaStrengthState: 'STRONG', directionalProgressATR: 0.2 }]);
    expect(marks.get(0)?.text).toBe('NORM RES');
  });

  it('labels the live candle', () => {
    const bars = [heldBid(0, 3.5), heldBid(1, 3.505)];
    const marks = bookMarks(bars, 1, bars.map(() => ({ deltaSide: 'SELL' as const, deltaStrengthState: 'STRONG' as const, directionalProgressATR: 0.2 })));
    expect(marks.get(1)?.short).toBe('S SUP');
  });
});

describe('entryMarks', () => {
  const bars = syntheticBars(400);
  const full = entryMarks(bars, null, annotateDeltaProgress(bars));

  it('produces marks on synthetic data', () => {
    expect(full.size).toBeGreaterThan(0);
    for (const mark of full.values()) {
      expect(mark.short).toMatch(/^[BS]1$/);
      expect(mark.state).toBe(1);
    }
  });

  it('never changes a past mark when later candles arrive (no lookahead)', () => {
    for (const cut of [60, 150, 275]) {
      const prefix = bars.slice(0, cut);
      const partial = entryMarks(prefix, null, annotateDeltaProgress(prefix));
      const expected = [...full].filter(([t]) => t < prefix[cut - 1]!.time + 1);
      expect([...partial]).toEqual(expected);
    }
  });

  it('skips the live candle', () => {
    const live = bars[bars.length - 1]!.time;
    const marks = entryMarks(bars, live, annotateDeltaProgress(bars, { lastIsLive: true }));
    expect(marks.has(live)).toBe(false);
  });
});
