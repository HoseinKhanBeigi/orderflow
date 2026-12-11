import type { HSERMConfig } from './config.js';
import { DEFAULT_HSERM_CONFIG } from './config.js';
import { EffortResponseEncoder } from './effort-response.js';
import { normalizeBar } from './footprint-data.js';
import { SequentialStateEncoder } from './sequential-state.js';
import type { EffortResponsePoint, HsermBar, HsermBarInput, SequentialState } from './types.js';

/**
 * Incremental completed-candle updater.
 * Each update encodes only the new candle from stored history.
 */
export class HsermRealtimeSession {
  private readonly history: HsermBar[] = [];
  private readonly points: EffortResponsePoint[] = [];
  private readonly encoder: EffortResponseEncoder;
  private readonly sequential: SequentialStateEncoder;

  constructor(private readonly config: HSERMConfig = DEFAULT_HSERM_CONFIG) {
    this.encoder = new EffortResponseEncoder(config);
    this.sequential = new SequentialStateEncoder(config);
  }

  pushCompleted(input: HsermBarInput): { point: EffortResponsePoint; state: SequentialState } | null {
    const bar = normalizeBar(input);
    if (!bar) return null;
    const point = this.encoder.encodeCompleted(this.history, bar);
    this.history.push(bar);
    this.points.push(point);
    const state = this.sequential.encodeAt(this.points, this.points.length - 1, this.config.lookback);
    return { point, state };
  }

  get length(): number {
    return this.history.length;
  }

  snapshot(): { bars: HsermBar[]; points: EffortResponsePoint[] } {
    return { bars: this.history.slice(), points: this.points.slice() };
  }
}
