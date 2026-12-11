import { priceToTick, tickSize } from '../footprint/tick-size.js';
import type { HSERMConfig } from './config.js';
import { DEFAULT_HSERM_CONFIG } from './config.js';
import type { EffortResponsePoint, HsermBar } from './types.js';

export interface SpatiotemporalVector {
  index: number;
  vector: number[];
  responseKind: 'event' | 'candle-close-proxy';
  centroid: number;
  concentration: number;
  migration: number;
  historicalAtClose: number;
  gained: number;
  retained: number;
}

function levelMap(bar: HsermBar): Map<number, { buy: number; sell: number }> {
  const map = new Map<number, { buy: number; sell: number }>();
  for (const level of bar.levels) {
    const price = priceToTick(level.price, tickSize(level.price));
    const prev = map.get(price) ?? { buy: 0, sell: 0 };
    prev.buy += level.buy;
    prev.sell += level.sell;
    map.set(price, prev);
  }
  return map;
}

function eventResponse(bar: HsermBar, price: number): number | null {
  if (!bar.trades.length) return null;
  const hits: number[] = [];
  for (let i = 0; i < bar.trades.length; i++) {
    const trade = bar.trades[i]!;
    if (priceToTick(trade.price) !== price) continue;
    const later = bar.trades[Math.min(bar.trades.length - 1, i + 3)];
    if (!later) continue;
    hits.push(later.price - trade.price);
  }
  if (!hits.length) return null;
  return hits.reduce((s, v) => s + v, 0) / hits.length;
}

/**
 * Footprint-level effort and response.
 * Without timestamped trades, local response is a candle-close proxy.
 */
export function encodeSpatiotemporal(
  bars: HsermBar[],
  series: EffortResponsePoint[],
  index: number,
  config: HSERMConfig = DEFAULT_HSERM_CONFIG,
): SpatiotemporalVector {
  const bar = bars[index]!;
  const point = series[index]!;
  const atr = Number.isFinite(point.atrPrior) ? point.atrPrior : 1;
  const tick = tickSize(bar.close);
  const closeTick = priceToTick(bar.close, tick);
  const levels = levelMap(bar);
  const vector: number[] = [];
  let usedEvent = bar.trades.length > 0;
  let volumeSum = 0;
  let weighted = 0;
  let maxVolume = 0;

  for (let offset = -config.spatialHalfWidth; offset <= config.spatialHalfWidth; offset++) {
    const price = Number((closeTick + offset * tick).toFixed(6));
    const level = levels.get(price) ?? { buy: 0, sell: 0 };
    const volume = level.buy + level.sell;
    const effort = (level.buy - level.sell) / (volume + config.epsilon);
    const event = eventResponse(bar, price);
    const traded = price >= bar.low && price <= bar.high ? 1 : 0;
    const proxy = ((bar.close - price) / (atr + config.epsilon)) * traded;
    const response = event == null ? proxy : event / (atr + config.epsilon);
    if (event == null) usedEvent = false;
    vector.push(effort, response, Math.log1p(volume));
    volumeSum += volume;
    weighted += volume * offset;
    maxVolume = Math.max(maxVolume, volume);
  }

  const centroid = volumeSum > 0 ? weighted / volumeSum : 0;
  const concentration = volumeSum > 0 ? maxVolume / volumeSum : 0;
  let previousCentroid = centroid;
  if (index > 0) {
    const prev = bars[index - 1]!;
    const prevTick = tickSize(prev.close);
    const prevClose = priceToTick(prev.close, prevTick);
    let prevVol = 0;
    let prevWeighted = 0;
    for (const level of prev.levels) {
      const volume = level.buy + level.sell;
      prevVol += volume;
      prevWeighted += volume * ((level.price - prevClose) / prevTick);
    }
    previousCentroid = prevVol > 0 ? prevWeighted / prevVol : 0;
  }

  let historicalAtClose = 0;
  const from = Math.max(0, index - config.lookback);
  for (let i = from; i < index; i++) {
    for (const level of bars[i]!.levels) {
      if (Math.abs(level.price - closeTick) <= tick / 2) historicalAtClose += level.buy + level.sell;
    }
  }

  const prevClose = bars[index - 1]?.close ?? bar.open;
  const gained = Math.abs(bar.close - prevClose) / Math.max(tick, config.epsilon);
  const retained = bars[index - 1] && Math.sign(bar.close - prevClose) === Math.sign(prevClose - (bars[index - 2]?.close ?? prevClose))
    ? 1
    : 0;

  vector.push(centroid, concentration, centroid - previousCentroid, Math.log1p(historicalAtClose), gained, retained);
  return {
    index,
    vector,
    responseKind: usedEvent ? 'event' : 'candle-close-proxy',
    centroid,
    concentration,
    migration: centroid - previousCentroid,
    historicalAtClose,
    gained,
    retained,
  };
}
