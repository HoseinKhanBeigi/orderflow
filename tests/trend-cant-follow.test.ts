import { describe, expect, it } from 'vitest';
import { trendCantFollowMarks, type TrendCantFollowBar } from '../src/effort-fail/trend-cant-follow.js';

function bar(
  i: number,
  open: number,
  close: number,
  buy: number,
  sell: number,
): TrendCantFollowBar {
  const high = Math.max(open, close) + 0.4;
  const low = Math.min(open, close) - 0.4;
  return {
    time: 1_700_000_000 + i * 900,
    open,
    high,
    low,
    close,
    totalBuy: buy,
    totalSell: sell,
  };
}

/** Quiet history so ATR and delta side can resolve, then a 6-candle trend. */
function history(count: number, start = 100): TrendCantFollowBar[] {
  const out: TrendCantFollowBar[] = [];
  let px = start;
  for (let i = 0; i < count; i++) {
    const close = px + (i % 2 === 0 ? 0.05 : -0.05);
    out.push(bar(i, px, close, 50, 50));
    px = close;
  }
  return out;
}

function downtrendThen(fail: TrendCantFollowBar): TrendCantFollowBar[] {
  const bars = history(16, 120);
  let px = bars[bars.length - 1]!.close;
  for (let n = 0; n < 6; n++) {
    const close = px - 1.2;
    bars.push(bar(bars.length, px, close, 30, 70));
    px = close;
  }
  bars.push({ ...fail, time: 1_700_000_000 + bars.length * 900 });
  return bars;
}

function uptrendThen(fail: TrendCantFollowBar): TrendCantFollowBar[] {
  const bars = history(16, 80);
  let px = bars[bars.length - 1]!.close;
  for (let n = 0; n < 6; n++) {
    const close = px + 1.2;
    bars.push(bar(bars.length, px, close, 70, 30));
    px = close;
  }
  bars.push({ ...fail, time: 1_700_000_000 + bars.length * 900 });
  return bars;
}

describe('trendCantFollowMarks', () => {
  it('marks a downtrend sell candle whose effort failed to follow', () => {
    const lastClose = 120;
    const bars = downtrendThen(bar(0, lastClose, lastClose + 0.8, 30, 70));
    // Rebuild the fail candle from the actual prior close.
    const prev = bars[bars.length - 2]!.close;
    bars[bars.length - 1] = bar(bars.length - 1, prev, prev + 0.8, 30, 70);
    const marks = trendCantFollowMarks(bars);
    expect(marks).toHaveLength(1);
    expect(marks[0]?.side).toBe('SELL');
    expect(marks[0]?.against).toBe(true);
    expect(marks[0]?.text).toBe('S FAIL');
  });

  it('marks an uptrend buy candle whose effort failed to follow', () => {
    const bars = uptrendThen(bar(0, 80, 79, 70, 30));
    const prev = bars[bars.length - 2]!.close;
    bars[bars.length - 1] = bar(bars.length - 1, prev, prev - 0.8, 70, 30);
    const marks = trendCantFollowMarks(bars);
    expect(marks).toHaveLength(1);
    expect(marks[0]?.side).toBe('BUY');
    expect(marks[0]?.against).toBe(true);
    expect(marks[0]?.text).toBe('B FAIL');
  });

  it('stays quiet when sell effort still moved price down', () => {
    const bars = downtrendThen(bar(0, 100, 99, 30, 70));
    const prev = bars[bars.length - 2]!.close;
    bars[bars.length - 1] = bar(bars.length - 1, prev, prev - 0.2, 30, 70);
    expect(trendCantFollowMarks(bars)).toHaveLength(0);
  });

  it('stays quiet when the trend effort still follows', () => {
    const bars = downtrendThen(bar(0, 100, 99, 30, 70));
    const prev = bars[bars.length - 2]!.close;
    bars[bars.length - 1] = bar(bars.length - 1, prev, prev - 0.9, 30, 70);
    expect(trendCantFollowMarks(bars)).toHaveLength(0);
  });

  it('stays quiet when the fail candle has no trend-side effort', () => {
    const bars = downtrendThen(bar(0, 100, 101, 70, 30));
    const prev = bars[bars.length - 2]!.close;
    bars[bars.length - 1] = bar(bars.length - 1, prev, prev + 0.8, 70, 30);
    expect(trendCantFollowMarks(bars)).toHaveLength(0);
  });

  it('does not mark the live forming candle', () => {
    const bars = downtrendThen(bar(0, 100, 101, 30, 70));
    const prev = bars[bars.length - 2]!.close;
    bars[bars.length - 1] = bar(bars.length - 1, prev, prev + 0.8, 30, 70);
    expect(trendCantFollowMarks(bars, { lastIsLive: true })).toHaveLength(0);
  });
});
