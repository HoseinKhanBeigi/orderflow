/**
 * Candle Effort–Response Spine (CERS) v2
 *
 * Deterministic per-candle geometry over footprint price levels.
 * No training, retrieval, Hilbert spaces, or neural models.
 *
 * Local fields at candle t, level i:
 *   Volume = Ask + Bid
 *   Delta  = Ask − Bid
 *   Effort = Delta / (Volume + ε)
 *   Response = (Close − PriceLevel) / (PreviousATR + ε)  // closing-position proxy
 *   Agreement = Effort × Response
 *   WeightedAgreement = Volume × Agreement
 *
 * Response is a closing-position proxy, not event-based absorption proof.
 */

import { priorAtr } from './delta-progress.js';
import type { FootprintBar, FootprintLevel } from './types.js';

export const CERS_VERSION = 'cers-v2';

export interface CersConfig {
  epsilon: number;
  atrLookback: number;
  minAtrBars: number;
  /** |Agreement| below this is neutral at a level. */
  agreementNeutral: number;
  /** |E| below this is treated as flat effort (no transition). */
  flatEffort: number;
  /** |Polarity| ≥ this → BUY / SELL effort label. */
  effortThreshold: number;
  /** |aggregate effort × internal response sign product| below this → WEAK. */
  responseWeakThreshold: number;
  /** Location bands as fraction of observed price span from low. */
  locationLowerMax: number;
  locationUpperMin: number;
}

export const DEFAULT_CERS_CONFIG: CersConfig = {
  epsilon: 1e-12,
  atrLookback: 14,
  minAtrBars: 5,
  agreementNeutral: 0.02,
  flatEffort: 0.05,
  effortThreshold: 0.12,
  responseWeakThreshold: 0.08,
  locationLowerMax: 0.33,
  locationUpperMin: 0.67,
};

export type CersResponseKind = 'candle-close-proxy' | 'event';
export type AgreementKind = 'agree' | 'disagree' | 'neutral';
export type EffortLabel = 'BUY' | 'SELL' | 'BALANCED';
export type ResponseLabel = 'WITH' | 'AGAINST' | 'WEAK';
export type LocationLabel = 'UPPER' | 'MIDDLE' | 'LOWER';

export interface CersLevel {
  price: number;
  buy: number;
  sell: number;
  volume: number;
  delta: number;
  effort: number;
  response: number;
  agreement: number;
  /** Volume share W = V / ΣV (for tension / relative mass). */
  weight: number;
  /** Volume × Agreement (absolute importance of local agreement). */
  weightedAgreement: number;
  responseKind: CersResponseKind;
  /** True when the level was visited (volume > 0). */
  observed: boolean;
}

export interface CersCompactLabels {
  effort: EffortLabel;
  response: ResponseLabel;
  location: LocationLabel;
}

export interface CandleSpine {
  time: number;
  incomplete: boolean;
  atr: number | null;
  open: number;
  close: number;
  previousClose: number | null;
  levels: CersLevel[];
  strength: number;
  polarity: number;
  /** Volume-weighted mean of Effort×Response = Σ(V·G)/ΣV. */
  spineAgreement: number;
  /** Alias retained for callers; equals spineAgreement. */
  effectiveness: number;
  tension: number;
  /** Close − Open for this candle. */
  internalResponse: number;
  /** Close − previous close (null if unavailable). */
  structuralResponse: number | null;
  buyCenter: number | null;
  sellCenter: number | null;
  volumeCenter: number | null;
  effortCenter: number | null;
  separation: number | null;
  closeVsVolumeCenter: number | null;
  closeVsEffortCenter: number | null;
  slopes: number[];
  curvatures: number[];
  /** Prices where effort dominance flips between neighbors. */
  transitions: number[];
  labels: CersCompactLabels;
}

export interface SpineEvolution {
  polarityChange: number;
  spineAgreementChange: number;
  effectivenessChange: number;
  tensionChange: number;
  strengthChange: number;
  buyCenterMigration: number | null;
  sellCenterMigration: number | null;
  volumeCenterMigration: number | null;
  effortCenterMigration: number | null;
  separationChange: number | null;
  /** Absolute-price alignment: mean |E_t − E_{t−1}| on shared prices. */
  absoluteEffortDrift: number | null;
  /** Relative shape: effort vectors resampled onto [0,1] range, L2 distance. */
  relativeShapeDistance: number | null;
  sharedLevels: number;
}

export interface CersBarLike {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  levels: FootprintLevel[] | Map<string | number, FootprintLevel>;
  totalBuy?: number;
  totalSell?: number;
}

function levelsOf(bar: CersBarLike): FootprintLevel[] {
  if (bar.levels instanceof Map) return [...bar.levels.values()];
  return Array.isArray(bar.levels) ? bar.levels : [];
}

function safeCenter(weights: number[], prices: number[]): number | null {
  let mass = 0;
  let sum = 0;
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i]!;
    if (!(w > 0) || !Number.isFinite(prices[i]!)) continue;
    mass += w;
    sum += prices[i]! * w;
  }
  if (!(mass > 0)) return null;
  return sum / mass;
}

export function compactLabelsForSpine(
  spine: Pick<
    CandleSpine,
    'polarity' | 'internalResponse' | 'effortCenter' | 'levels'
  >,
  config: CersConfig = DEFAULT_CERS_CONFIG,
): CersCompactLabels {
  const absPol = Math.abs(spine.polarity);
  const effort: EffortLabel =
    absPol < config.effortThreshold ? 'BALANCED' : spine.polarity > 0 ? 'BUY' : 'SELL';

  const internal = spine.internalResponse;
  const product = spine.polarity * internal;
  let response: ResponseLabel = 'WEAK';
  if (
    absPol >= config.effortThreshold &&
    Math.abs(internal) > config.epsilon &&
    Math.abs(product) >= config.responseWeakThreshold
  ) {
    response = product > 0 ? 'WITH' : 'AGAINST';
  } else if (absPol < config.effortThreshold || Math.abs(internal) <= config.epsilon) {
    response = 'WEAK';
  } else {
    response = product > 0 ? 'WITH' : 'AGAINST';
  }

  let location: LocationLabel = 'MIDDLE';
  if (spine.effortCenter != null && spine.levels.length > 0) {
    const lo = spine.levels[0]!.price;
    const hi = spine.levels[spine.levels.length - 1]!.price;
    const span = hi - lo;
    if (span > config.epsilon) {
      const u = (spine.effortCenter - lo) / span;
      if (u <= config.locationLowerMax) location = 'LOWER';
      else if (u >= config.locationUpperMin) location = 'UPPER';
      else location = 'MIDDLE';
    } else {
      location = 'MIDDLE';
    }
  }

  return { effort, response, location };
}

/** Build one ordered spine for a candle. Levels with zero volume are omitted. */
export function buildCandleSpine(
  bar: CersBarLike,
  atrPrior: number | null,
  options: Partial<CersConfig> & {
    incomplete?: boolean;
    previousClose?: number | null;
  } = {},
): CandleSpine {
  const config = { ...DEFAULT_CERS_CONFIG, ...options };
  const incomplete = !!options.incomplete;
  const eps = config.epsilon;
  const atr = atrPrior != null && atrPrior > 0 ? atrPrior : null;
  const close = Number(bar.close);
  const open = Number(bar.open);
  const previousClose =
    options.previousClose != null && Number.isFinite(options.previousClose)
      ? Number(options.previousClose)
      : null;

  const raw = levelsOf(bar)
    .map((lv) => ({
      price: Number(lv.price),
      buy: Math.max(0, Number(lv.buy) || 0),
      sell: Math.max(0, Number(lv.sell) || 0),
    }))
    .filter((lv) => Number.isFinite(lv.price) && (lv.buy > 0 || lv.sell > 0))
    .sort((a, b) => a.price - b.price);

  const totalVolume = raw.reduce((s, lv) => s + lv.buy + lv.sell, 0);
  const levels: CersLevel[] = raw.map((lv) => {
    const volume = lv.buy + lv.sell;
    const delta = lv.buy - lv.sell;
    const effort = delta / (volume + eps);
    const response =
      atr != null && Number.isFinite(close) ? (close - lv.price) / (atr + eps) : 0;
    const agreement = effort * response;
    const weight = totalVolume > 0 ? volume / totalVolume : 0;
    return {
      price: lv.price,
      buy: lv.buy,
      sell: lv.sell,
      volume,
      delta,
      effort,
      response,
      agreement,
      weight,
      weightedAgreement: volume * agreement,
      responseKind: 'candle-close-proxy' as const,
      observed: volume > 0,
    };
  });

  let strength = 0;
  let sumD = 0;
  let sumV = 0;
  let sumVG = 0;
  for (const lv of levels) {
    strength += Math.abs(lv.delta);
    sumD += lv.delta;
    sumV += lv.volume;
    sumVG += lv.weightedAgreement;
  }
  const polarity = sumD / (sumV + eps);
  const spineAgreement = sumV > 0 ? sumVG / sumV : 0;

  let tension = 0;
  if (sumV > 0) {
    let meanE = 0;
    for (const lv of levels) meanE += lv.weight * lv.effort;
    for (const lv of levels) {
      const d = lv.effort - meanE;
      tension += lv.weight * d * d;
    }
  }

  const buyCenter = safeCenter(
    levels.map((l) => l.buy),
    levels.map((l) => l.price),
  );
  const sellCenter = safeCenter(
    levels.map((l) => l.sell),
    levels.map((l) => l.price),
  );
  const volumeCenter = safeCenter(
    levels.map((l) => l.volume),
    levels.map((l) => l.price),
  );
  const effortCenter = safeCenter(
    levels.map((l) => Math.abs(l.delta)),
    levels.map((l) => l.price),
  );
  const separation =
    buyCenter != null && sellCenter != null ? buyCenter - sellCenter : null;

  const slopes: number[] = [];
  for (let i = 0; i < levels.length - 1; i++) {
    const dp = levels[i + 1]!.price - levels[i]!.price;
    if (!(Math.abs(dp) > eps)) {
      slopes.push(0);
      continue;
    }
    slopes.push((levels[i + 1]!.effort - levels[i]!.effort) / dp);
  }

  const curvatures: number[] = [];
  for (let i = 0; i < slopes.length - 1; i++) {
    const dp = levels[i + 1]!.price - levels[i]!.price;
    if (!(Math.abs(dp) > eps)) {
      curvatures.push(0);
      continue;
    }
    curvatures.push((slopes[i + 1]! - slopes[i]!) / dp);
  }

  const transitions: number[] = [];
  for (let i = 0; i < levels.length - 1; i++) {
    const a = levels[i]!.effort;
    const b = levels[i + 1]!.effort;
    if (Math.abs(a) < config.flatEffort || Math.abs(b) < config.flatEffort) continue;
    if (a * b < 0) transitions.push((levels[i]!.price + levels[i + 1]!.price) / 2);
  }

  const internalResponse = Number.isFinite(close) && Number.isFinite(open) ? close - open : 0;
  const structuralResponse =
    previousClose != null && Number.isFinite(close) ? close - previousClose : null;

  const draft = {
    polarity,
    internalResponse,
    effortCenter,
    levels,
  };
  const labels = compactLabelsForSpine(draft, config);

  return {
    time: bar.time,
    incomplete,
    atr,
    open,
    close,
    previousClose,
    levels,
    strength,
    polarity,
    spineAgreement,
    effectiveness: spineAgreement,
    tension,
    internalResponse,
    structuralResponse,
    buyCenter,
    sellCenter,
    volumeCenter,
    effortCenter,
    separation,
    closeVsVolumeCenter: volumeCenter != null ? close - volumeCenter : null,
    closeVsEffortCenter: effortCenter != null ? close - effortCenter : null,
    slopes,
    curvatures,
    transitions,
    labels,
  };
}

/** Resample effort onto a unit interval by relative position inside the candle range. */
function relativeEffortProfile(spine: CandleSpine, samples = 16): number[] {
  if (!spine.levels.length) return Array.from({ length: samples }, () => 0);
  const lo = spine.levels[0]!.price;
  const hi = spine.levels[spine.levels.length - 1]!.price;
  const span = hi - lo;
  const out: number[] = [];
  for (let s = 0; s < samples; s++) {
    const u = samples === 1 ? 0.5 : s / (samples - 1);
    const price = lo + u * (span || 0);
    let best = spine.levels[0]!;
    let bestDist = Math.abs(best.price - price);
    for (const lv of spine.levels) {
      const d = Math.abs(lv.price - price);
      if (d < bestDist) {
        best = lv;
        bestDist = d;
      }
    }
    out.push(best.effort);
  }
  return out;
}

/** Compare consecutive spines. Absolute = same prices; relative = internal shape. */
export function compareSpines(previous: CandleSpine, current: CandleSpine): SpineEvolution {
  const prevMap = new Map(previous.levels.map((lv) => [lv.price.toFixed(8), lv]));
  let shared = 0;
  let drift = 0;
  for (const lv of current.levels) {
    const prior = prevMap.get(lv.price.toFixed(8));
    if (!prior) continue;
    shared += 1;
    drift += Math.abs(lv.effort - prior.effort);
  }

  const a = relativeEffortProfile(previous);
  const b = relativeEffortProfile(current);
  let shape = 0;
  for (let i = 0; i < a.length; i++) shape += (a[i]! - b[i]!) ** 2;
  shape = Math.sqrt(shape / a.length);

  const mig = (from: number | null, to: number | null) =>
    from != null && to != null ? to - from : null;

  const spineAgreementChange = current.spineAgreement - previous.spineAgreement;

  return {
    polarityChange: current.polarity - previous.polarity,
    spineAgreementChange,
    effectivenessChange: spineAgreementChange,
    tensionChange: current.tension - previous.tension,
    strengthChange: current.strength - previous.strength,
    buyCenterMigration: mig(previous.buyCenter, current.buyCenter),
    sellCenterMigration: mig(previous.sellCenter, current.sellCenter),
    volumeCenterMigration: mig(previous.volumeCenter, current.volumeCenter),
    effortCenterMigration: mig(previous.effortCenter, current.effortCenter),
    separationChange:
      previous.separation != null && current.separation != null
        ? current.separation - previous.separation
        : null,
    absoluteEffortDrift: shared > 0 ? drift / shared : null,
    relativeShapeDistance: shape,
    sharedLevels: shared,
  };
}

export interface AnnotatedCersBar {
  spine: CandleSpine;
  evolution: SpineEvolution | null;
}

/**
 * Annotate a chronological bar series.
 * ATR for bar i uses only completed candles before i (no look-ahead).
 * Completed spines are stable when bar content is unchanged.
 */
export function annotateBarsWithCers(
  bars: CersBarLike[],
  options: Partial<CersConfig> & { lastIsLive?: boolean } = {},
): AnnotatedCersBar[] {
  const config = { ...DEFAULT_CERS_CONFIG, ...options };
  const lastIsLive = !!options.lastIsLive;
  const out: AnnotatedCersBar[] = [];
  let previous: CandleSpine | null = null;

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i]!;
    const incomplete = lastIsLive && i === bars.length - 1;
    const atr = priorAtr(bars, i, config.atrLookback, config.minAtrBars);
    const previousClose = i > 0 ? Number(bars[i - 1]!.close) : null;
    const spine = buildCandleSpine(bar, atr, { ...config, incomplete, previousClose });
    const evolution = previous ? compareSpines(previous, spine) : null;
    out.push({ spine, evolution });
    if (!incomplete) previous = spine;
  }
  return out;
}

/** Incremental cache for completed candles; developing candle always recomputed. */
export class CersEngine {
  private readonly cache = new Map<number, { key: string; spine: CandleSpine }>();
  private previousCompleted: CandleSpine | null = null;

  constructor(private readonly config: CersConfig = DEFAULT_CERS_CONFIG) {}

  private signature(bar: CersBarLike, incomplete: boolean, previousClose: number | null): string {
    const levels = levelsOf(bar);
    let buy = 0;
    let sell = 0;
    for (const lv of levels) {
      buy += lv.buy;
      sell += lv.sell;
    }
    return `${incomplete ? 1 : 0}|${bar.open}|${bar.close}|${previousClose ?? 'na'}|${buy}|${sell}|${levels.length}`;
  }

  compute(
    bars: CersBarLike[],
    options: { lastIsLive?: boolean } = {},
  ): AnnotatedCersBar[] {
    const lastIsLive = !!options.lastIsLive;
    const out: AnnotatedCersBar[] = [];
    this.previousCompleted = null;

    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i]!;
      const incomplete = lastIsLive && i === bars.length - 1;
      const atr = priorAtr(bars, i, this.config.atrLookback, this.config.minAtrBars);
      const previousClose = i > 0 ? Number(bars[i - 1]!.close) : null;
      const key = this.signature(bar, incomplete, previousClose);
      let spine: CandleSpine;
      if (!incomplete) {
        const hit = this.cache.get(bar.time);
        if (hit && hit.key === key) spine = hit.spine;
        else {
          spine = buildCandleSpine(bar, atr, {
            ...this.config,
            incomplete: false,
            previousClose,
          });
          this.cache.set(bar.time, { key, spine });
        }
      } else {
        spine = buildCandleSpine(bar, atr, {
          ...this.config,
          incomplete: true,
          previousClose,
        });
      }
      const evolution = this.previousCompleted
        ? compareSpines(this.previousCompleted, spine)
        : null;
      out.push({ spine, evolution });
      if (!incomplete) this.previousCompleted = spine;
    }

    if (this.cache.size > 4000) {
      const keep = new Set(bars.slice(-2000).map((b) => b.time));
      for (const time of this.cache.keys()) {
        if (!keep.has(time)) this.cache.delete(time);
      }
    }
    return out;
  }
}

/** Agreement kind for visualization (cyan / orange / gray — not bid/ask red-green). */
export function agreementColor(
  agreement: number,
  neutral = DEFAULT_CERS_CONFIG.agreementNeutral,
): AgreementKind {
  if (agreement > neutral) return 'agree';
  if (agreement < -neutral) return 'disagree';
  return 'neutral';
}

/** Compact tip text for a spine level. */
export function cersLevelTip(level: CersLevel, spine: CandleSpine): string {
  return [
    `CERS @ ${level.price}`,
    `Ask ${level.buy.toFixed(0)}  Bid ${level.sell.toFixed(0)}  V ${level.volume.toFixed(0)}`,
    `Δ ${level.delta >= 0 ? '+' : ''}${level.delta.toFixed(0)}  Effort ${level.effort.toFixed(3)}`,
    `Response ${level.response.toFixed(3)} (${level.responseKind})`,
    `Agreement ${level.agreement.toFixed(3)}  V×G ${level.weightedAgreement.toFixed(2)}`,
    spine.incomplete ? 'Developing candle (provisional)' : 'Completed candle',
    'Response = (Close − level) / prior ATR — not absorption proof.',
  ].join('\n');
}

export function cersSpineTip(spine: CandleSpine, evolution: SpineEvolution | null): string {
  const lines = [
    'Candle Effort–Response Spine',
    spine.incomplete ? 'Developing (provisional)' : 'Completed',
    `EFFORT: ${spine.labels.effort}`,
    `RESPONSE: ${spine.labels.response}`,
    `LOCATION: ${spine.labels.location}`,
    `Polarity ${spine.polarity.toFixed(3)}`,
    `SpineAgreement ${spine.spineAgreement.toFixed(4)}`,
    `Tension ${spine.tension.toFixed(4)}  Strength Σ|Δ| ${spine.strength.toFixed(0)}`,
    `InternalResponse Close−Open ${spine.internalResponse.toFixed(4)}`,
    `StructuralResponse Close−Prev ${spine.structuralResponse?.toFixed(4) ?? '—'}`,
    `EffCtr ${spine.effortCenter?.toFixed(4) ?? '—'}  VolCtr ${spine.volumeCenter?.toFixed(4) ?? '—'}`,
    `BuyCtr ${spine.buyCenter?.toFixed(4) ?? '—'}  SellCtr ${spine.sellCenter?.toFixed(4) ?? '—'}`,
  ];
  if (evolution) {
    lines.push(
      '',
      'vs previous spine',
      `Δ polarity ${evolution.polarityChange.toFixed(3)}`,
      `Δ spine agreement ${evolution.spineAgreementChange.toFixed(4)}`,
      `Δ tension ${evolution.tensionChange.toFixed(4)}`,
      `effort center migrate ${evolution.effortCenterMigration?.toFixed(4) ?? '—'}`,
      `abs effort drift ${evolution.absoluteEffortDrift?.toFixed(3) ?? '—'}`,
      `rel shape dist ${evolution.relativeShapeDistance?.toFixed(3) ?? '—'}`,
    );
  }
  return lines.join('\n');
}

/** Convenience for FootprintBar arrays from the engine. */
export function spinesFromFootprintBars(
  bars: FootprintBar[],
  options: Partial<CersConfig> & { lastIsLive?: boolean } = {},
): AnnotatedCersBar[] {
  return annotateBarsWithCers(bars, options);
}
