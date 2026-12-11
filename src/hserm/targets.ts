import type { HSERMConfig } from './config.js';
import { DEFAULT_HSERM_CONFIG } from './config.js';
import type { EffortResponsePoint, LabeledOutcome, NextCandleClass } from './types.js';
import type { HsermBar } from './types.js';

export function classifyDisplacement(displacement: number, atr: number, threshold: number): NextCandleClass {
  const band = threshold * atr;
  if (displacement > band) return 'UP';
  if (displacement < -band) return 'DOWN';
  return 'NEUTRAL';
}

/**
 * Label of the candle after `index`.
 * Structural: Close(t+1) - Close(t).
 * Internal: Close(t+1) - Open(t+1).
 * Neutral band uses ATR known at the close of t.
 */
export function labelAt(
  bars: HsermBar[],
  series: EffortResponsePoint[],
  index: number,
  config: HSERMConfig = DEFAULT_HSERM_CONFIG,
): LabeledOutcome | null {
  const next = bars[index + 1];
  const current = bars[index];
  const point = series[index];
  if (!next || !current || !point || !Number.isFinite(point.atrKnown) || point.atrKnown <= 0) return null;
  const displacement =
    config.target === 'internal' ? next.close - next.open : next.close - current.close;
  return {
    index,
    label: classifyDisplacement(displacement, point.atrKnown, config.neutralAtrThreshold),
    displacement,
    atr: point.atrKnown,
    kind: config.target,
  };
}

export function classIndex(label: NextCandleClass): number {
  if (label === 'DOWN') return 0;
  if (label === 'NEUTRAL') return 1;
  return 2;
}

export function classFromIndex(index: number): NextCandleClass {
  if (index === 0) return 'DOWN';
  if (index === 1) return 'NEUTRAL';
  return 'UP';
}
