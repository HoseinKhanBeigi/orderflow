import { predictEachCandle, type CandlePrediction } from './predict-candles.js';
import type { HsermBarInput, HsermLevel } from './types.js';

export interface ChartBarLike {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  totalBuy?: number;
  totalSell?: number;
  levels?: Map<string | number, HsermLevel> | HsermLevel[] | Array<[number, number, number]>;
}

export interface ChartPredictionView {
  /** Prediction issued at the previous completed candle, for this candle. */
  byTime: Record<string, CandlePrediction>;
  /** Forecast issued at the latest completed candle, for the candle after it. */
  nextCall: CandlePrediction | null;
  nextFromTime: number | null;
}

function levelsOf(bar: ChartBarLike): HsermLevel[] {
  const source = bar.levels;
  if (!source) return [];
  if (source instanceof Map) return [...source.values()];
  if (Array.isArray(source)) {
    return source.map((item) => (Array.isArray(item) ? { price: item[0], buy: item[1], sell: item[2] } : item));
  }
  return [];
}

function toInput(bar: ChartBarLike): HsermBarInput {
  return {
    time: bar.time,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    totalBuy: bar.totalBuy ?? 0,
    totalSell: bar.totalSell ?? 0,
    levels: levelsOf(bar),
  };
}

/**
 * Predictions for the footprint chart.
 * The label on a candle is the call made at the previous completed close.
 */
export function chartCandlePredictions(
  bars: ChartBarLike[],
  liveTime: number | null = null,
): ChartPredictionView {
  const completed = bars.filter((bar) => liveTime == null || bar.time !== liveTime).slice(-360);
  const rows = predictEachCandle(completed.map(toInput), {
    model: 'M6',
    config: {
      lookback: 5,
      minTrain: 48,
      walkStep: 40,
      logisticSteps: 40,
      neighbors: 15,
      maxHistory: 240,
    },
  });

  const byTime: Record<string, CandlePrediction> = {};
  for (const row of rows) {
    const target = completed[row.nextIndex];
    if (target) byTime[String(target.time)] = row;
    else if (liveTime != null && row.nextIndex === completed.length) byTime[String(liveTime)] = row;
  }

  const nextCall = rows.length ? rows[rows.length - 1]! : null;
  const nextFromTime = nextCall ? completed[nextCall.index]?.time ?? null : null;
  return { byTime, nextCall, nextFromTime };
}
