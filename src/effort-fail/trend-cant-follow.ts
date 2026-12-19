/**
 * Trend candle that can't follow, because that side's effort failed.
 *
 * Trend: the 6 closed candles before this one drifted at least 0.25%.
 * Effort: this candle's delta is that trend side.
 * Effort failed: PROG went against that delta. Price did not follow the effort.
 *
 * Downtrend + sell effort failed → S FAIL
 * Uptrend + buy effort failed → B FAIL
 *
 * Closed candles only. The mark describes the candle that already closed.
 */

import { annotateDeltaProgress, type DeltaProgressBar, type DeltaProgressResult } from '../footprint/delta-progress.js';

export const TREND_CANT_FOLLOW_LOOKBACK = 6;
export const TREND_CANT_FOLLOW_DRIFT = 0.0025;
export const TREND_CANT_FOLLOW_FLAT = 0.0005;

export type TrendSide = 'BUY' | 'SELL';

export interface TrendCantFollowBar extends DeltaProgressBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface TrendCantFollowMark {
  time: number;
  index: number;
  side: TrendSide;
  trend: TrendSide;
  text: string;
  short: string;
  color: string;
  tip: string;
  delta: number | null;
  deltaSide: string;
  prog: number | null;
  closeVsPrev: number | null;
  against: boolean;
  closeFailed: boolean;
}

function known(n: number | null | undefined): n is number {
  return n != null && Number.isFinite(n);
}

function trendOf(bars: TrendCantFollowBar[], index: number): TrendSide | null {
  const start = index - TREND_CANT_FOLLOW_LOOKBACK;
  if (start < 0) return null;
  const first = bars[start]?.close;
  const last = bars[index - 1]?.close;
  if (!known(first) || !known(last) || !(first > 0)) return null;
  const change = (last - first) / first;
  if (change <= -TREND_CANT_FOLLOW_DRIFT) return 'SELL';
  if (change >= TREND_CANT_FOLLOW_DRIFT) return 'BUY';
  return null;
}

function closeVsPrev(bars: TrendCantFollowBar[], index: number): number | null {
  const prev = bars[index - 1]?.close;
  const close = bars[index]?.close;
  if (!known(prev) || !known(close) || !(prev > 0)) return null;
  return (close - prev) / prev;
}

function closeContinued(side: TrendSide, change: number | null): boolean {
  if (change == null) return false;
  return side === 'SELL' ? change < -TREND_CANT_FOLLOW_FLAT : change > TREND_CANT_FOLLOW_FLAT;
}

function bodyAgainst(bar: TrendCantFollowBar, side: TrendSide): boolean {
  if (![bar.open, bar.close].every((n) => Number.isFinite(n))) return false;
  return side === 'SELL' ? bar.close > bar.open : bar.close < bar.open;
}

function effortFailed(
  bar: TrendCantFollowBar,
  row: DeltaProgressResult | undefined,
  side: TrendSide,
  change: number | null,
): { failed: boolean; against: boolean; closeFailed: boolean } {
  const deltaSide = row?.deltaSide ?? 'NONE';
  if (deltaSide !== side) return { failed: false, against: false, closeFailed: false };
  const prog = row?.directionalProgressATR;
  const against = known(prog) ? prog < 0 : bodyAgainst(bar, side);
  const closeFailed = !closeContinued(side, change);
  return { failed: against, against, closeFailed };
}

function markOf(
  bars: TrendCantFollowBar[],
  index: number,
  side: TrendSide,
  row: DeltaProgressResult | undefined,
  change: number | null,
  against: boolean,
  closeFailed: boolean,
): TrendCantFollowMark {
  const sell = side === 'SELL';
  const label = sell ? 'S FAIL' : 'B FAIL';
  return {
    time: bars[index]!.time,
    index,
    side,
    trend: side,
    text: label,
    short: label,
    color: sell ? '#fca5a5' : '#86efac',
    tip: sell
      ? 'S FAIL\nDowntrend. Sell effort failed: price moved against the sell delta. Not a sell setup.'
      : 'B FAIL\nUptrend. Buy effort failed: price moved against the buy delta. Not a buy setup.',
    delta: row?.delta ?? null,
    deltaSide: row?.deltaSide ?? 'NONE',
    prog: known(row?.directionalProgressATR) ? row!.directionalProgressATR : null,
    closeVsPrev: change,
    against,
    closeFailed,
  };
}

/** Marks closed candles only. Pass lastIsLive so the forming candle stays unlabeled. */
export function trendCantFollowMarks(
  bars: TrendCantFollowBar[],
  options: { lastIsLive?: boolean; progress?: DeltaProgressResult[] } = {},
): TrendCantFollowMark[] {
  if (!bars.length) return [];
  const last = options.lastIsLive ? bars.length - 1 : bars.length;
  const progress = options.progress ?? annotateDeltaProgress(bars, { lastIsLive: !!options.lastIsLive });
  const marks: TrendCantFollowMark[] = [];
  for (let index = TREND_CANT_FOLLOW_LOOKBACK; index < last; index++) {
    const trend = trendOf(bars, index);
    if (!trend) continue;
    const change = closeVsPrev(bars, index);
    const row = progress[index];
    const result = effortFailed(bars[index]!, row, trend, change);
    if (!result.failed) continue;
    marks.push(markOf(bars, index, trend, row, change, result.against, result.closeFailed));
  }
  return marks;
}
