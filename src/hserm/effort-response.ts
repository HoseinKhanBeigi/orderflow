import { priorAtr, trueRange } from '../footprint/delta-progress.js';
import type { HSERMConfig } from './config.js';
import { DEFAULT_HSERM_CONFIG } from './config.js';
import type { FootprintData } from './footprint-data.js';
import type { EffortResponseHypothesis, EffortResponsePoint, HsermBar } from './types.js';

/** ATR known at the close of `index`, including that completed candle. */
export function atrKnownAtClose(
  bars: Array<Pick<HsermBar, 'high' | 'low' | 'close'>>,
  index: number,
  lookback: number,
  minBars: number,
): number | null {
  if (index < 0 || index >= bars.length) return null;
  const start = Math.max(1, index + 1 - lookback);
  let sum = 0;
  let n = 0;
  for (let i = start; i <= index; i++) {
    const prevClose = bars[i - 1]?.close ?? null;
    const tr = trueRange(bars[i]!.high, bars[i]!.low, prevClose);
    if (tr == null || !Number.isFinite(tr)) continue;
    sum += tr;
    n += 1;
  }
  if (n < minBars) return null;
  const atr = sum / n;
  if (!(atr > 0) || !Number.isFinite(atr)) return null;
  return atr;
}

export function classifyHypothesis(
  effort: number,
  response: number,
  config: HSERMConfig,
): EffortResponseHypothesis {
  const absE = Math.abs(effort);
  const absR = Math.abs(response);
  if (absE >= config.flatEffort && effort * response < 0) return 'OPPOSITE_DIRECTION';
  if (absE >= config.strongEffort && absR <= config.weakResponseAtr) return 'STRONG_EFFORT_WEAK_RESPONSE';
  if (absE < config.flatEffort && absR > config.weakResponseAtr * 3) return 'WEAK_EFFORT_STRONG_RESPONSE';
  if (effort >= config.strongEffort && response > config.weakResponseAtr) return 'EFFECTIVE_BUYING';
  if (effort <= -config.strongEffort && response < -config.weakResponseAtr) return 'EFFECTIVE_SELLING';
  if (effort >= config.flatEffort && response <= config.weakResponseAtr) return 'INEFFECTIVE_BUYING';
  if (effort <= -config.flatEffort && response >= -config.weakResponseAtr) return 'INEFFECTIVE_SELLING';
  return 'NEUTRAL';
}

function retentionOf(internal: number, structural: number, floor: number): number | null {
  if (!Number.isFinite(internal) || !Number.isFinite(structural)) return null;
  const denom = Math.abs(internal) < floor ? Math.sign(internal || 1) * floor : internal;
  const value = structural / denom;
  return Number.isFinite(value) ? value : null;
}

export class EffortResponseEncoder {
  constructor(private readonly config: HSERMConfig = DEFAULT_HSERM_CONFIG) {}

  encode(data: FootprintData | HsermBar[]): EffortResponsePoint[] {
    const bars = Array.isArray(data) ? data : data.bars;
    return bars.map((_, index) => this.encodeIndex(bars, index));
  }

  encodeIndex(bars: HsermBar[], index: number): EffortResponsePoint {
    const bar = bars[index]!;
    const cfg = this.config;
    const buy = bar.totalBuy;
    const sell = bar.totalSell;
    const delta = buy - sell;
    const volume = buy + sell;
    const effort = delta / (volume + cfg.epsilon);
    const internal = bar.close - bar.open;
    const prev = bars[index - 1];
    const structural = prev ? bar.close - prev.close : Number.NaN;
    const atr = priorAtr(bars, index, cfg.atrLookback, cfg.minAtrBars);
    const known = atrKnownAtClose(bars, index, cfg.atrLookback, cfg.minAtrBars);
    const valid = atr != null && Number.isFinite(effort);
    const response = valid ? internal / (atr + cfg.epsilon) : Number.NaN;
    const structuralAtr = valid && Number.isFinite(structural) ? structural / (atr + cfg.epsilon) : Number.NaN;
    const signed = Math.abs(effort) < cfg.flatEffort ? 0 : Math.sign(effort);
    return {
      index,
      time: bar.time,
      aggressiveBuy: buy,
      aggressiveSell: sell,
      delta,
      absDelta: Math.abs(delta),
      volume,
      effort,
      response,
      internalResponse: internal,
      structuralResponse: structural,
      structuralResponseAtr: structuralAtr,
      atrPrior: atr ?? Number.NaN,
      atrKnown: known ?? Number.NaN,
      magnitude: valid ? Math.hypot(effort, response) : Number.NaN,
      angle: valid ? Math.atan2(response, effort) : Number.NaN,
      effectiveness: valid ? signed * response : Number.NaN,
      retention: retentionOf(internal, structural, cfg.epsilon * 1e6 + 1e-9),
      hypothesis: valid ? classifyHypothesis(effort, response, cfg) : 'NEUTRAL',
      valid,
    };
  }

  /** Encode one newly completed candle. `history` is prior completed bars only. */
  encodeCompleted(history: HsermBar[], bar: HsermBar): EffortResponsePoint {
    return this.encodeIndex([...history, bar], history.length);
  }
}
