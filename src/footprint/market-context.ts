/**
 * Footprint market context: spatial concentration, territory retention and
 * sequential confirmation.
 *
 * Built on top of the effort–response disagreement module. Box classification
 * (A, B, V, D, E, L, H, position, BUY_/SELL_DISAGREEMENT, strength) and the
 * candle's BD / SD ratios and balance come from `analyzeDisagreementCandle`;
 * ATR is `priorAtr` from delta-progress (mean true range of prior candles only).
 * Nothing here re-derives those numbers.
 *
 *   Module 1  Spatial concentration: where executed, buying, selling and |Δ|
 *             volume sits against the close, dominant boxes, centre migration.
 *   Module 2  Territory retention: how much of a fixed reference move the close
 *             keeps, against the aggressive effort that opposes it.
 *   Module 3  Sequential confirmation: a feature vector per completed candle,
 *             window statistics over 3 / 5 / 10 candles, eight research
 *             patterns with explicit conditions, and deterministic states.
 *
 * Deterministic and causal. A candle's numbers use its own footprint and earlier
 * candles only; thresholds use earlier completed candles only. The forming
 * candle is provisional and never enters a sequence. Everything is descriptive:
 * no probability, no prediction, no trade instruction.
 *
 * Box price P(i): the footprint carries no per-box traded-price average, so the
 * box midpoint is used (documented approximation, ≤ half a box of error).
 */

import { priorAtr } from './delta-progress.js';
import {
  DISAGREEMENT_DEFAULTS,
  analyzeDisagreementCandle,
  resolveDisagreementConfig,
  type DisagreementBarInput,
  type DisagreementBox,
  type DisagreementCandle,
  type DisagreementConfig,
  type DisagreementLevelInput,
} from './disagreement.js';

/* ─────────────────────────────── config ─────────────────────────────── */

export interface MarketContextConfig {
  /** Prior candles in the ATR mean. */
  atrLookback: number;
  /** Prior candles required before ATR exists. */
  minAtrBars: number;
  /** Method B: |close − open| ≥ this × prior ATR marks an expansion candle. */
  expansionBodyAtr: number;
  /** A reference move smaller than this × ATR is ignored. */
  minDisplacementAtr: number;
  /** Absolute floor for a reference move, in price (used when ATR is missing too). */
  minDisplacementAbs: number;
  /** Prior completed candles in the |Δ| percentile baseline. */
  effortLookback: number;
  /** Prior completed candles needed before an effort percentile is published. */
  effortMinHistory: number;
  /** Opposing effort at or above this percentile of prior |Δ| is HIGH. */
  strongEffortPct: number;
  /** At or below this percentile is LOW. */
  weakEffortPct: number;
  /** |migration| / ATR at or below this is STABLE. */
  migrationStableAtr: number;
  /** Sequential windows, in completed candles. */
  windows: number[];
  /** Window used for the chart label and transitions. Must be one of `windows`. */
  primaryWindow: number;
  /** Slope threshold per candle for unit-free ratios (BD, SD, DB, normalized effort). */
  slopeEps: number;
  /** Slope threshold per candle for ATR-normalized features. */
  slopeEpsAtr: number;
  /** Persistence ratio from which a matched pattern is PERSISTENT. */
  persistenceMin: number;
  /** Retention at or above this is a "significant portion" of the reference move. */
  retainMin: number;
  /** Close within this many ATR of a centre counts as "struggling" around it. */
  centerTolAtr: number;
  /** A high / low within this many ATR of the window extreme is a boundary test. */
  boundaryTolAtr: number;
  /** BD / SD ratio from which a candle counts as carrying that disagreement. */
  disagreementMinRatio: number;
  /** Box thresholds passed through to the disagreement module. */
  disagreement: Partial<DisagreementConfig>;
}

export const MARKET_CONTEXT_DEFAULTS: MarketContextConfig = {
  atrLookback: 14,
  minAtrBars: 5,
  expansionBodyAtr: 1.0,
  minDisplacementAtr: 0.1,
  minDisplacementAbs: 0,
  effortLookback: 50,
  effortMinHistory: 10,
  strongEffortPct: 70,
  weakEffortPct: 30,
  migrationStableAtr: 0.05,
  windows: [3, 5, 10],
  primaryWindow: 5,
  slopeEps: 0.02,
  slopeEpsAtr: 0.02,
  persistenceMin: 0.6,
  retainMin: 0.5,
  centerTolAtr: 0.1,
  boundaryTolAtr: 0.15,
  disagreementMinRatio: DISAGREEMENT_DEFAULTS.persistenceMinRatio,
  disagreement: {},
};

function finite(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

function clean(n: number): number {
  return Number(n.toFixed(10));
}

export function resolveMarketContextConfig(config: Partial<MarketContextConfig> = {}): MarketContextConfig {
  const out: MarketContextConfig = { ...MARKET_CONTEXT_DEFAULTS };
  for (const [k, v] of Object.entries(config)) {
    if (v !== undefined) (out as unknown as Record<string, unknown>)[k] = v;
  }
  for (const key of [
    'expansionBodyAtr', 'minDisplacementAtr', 'minDisplacementAbs', 'migrationStableAtr', 'slopeEps',
    'slopeEpsAtr', 'persistenceMin', 'retainMin', 'centerTolAtr', 'boundaryTolAtr', 'disagreementMinRatio',
  ] as const) {
    if (!finite(out[key]) || out[key] < 0) throw new RangeError(`${key} must be a finite number ≥ 0`);
  }
  for (const key of ['atrLookback', 'minAtrBars', 'effortLookback', 'effortMinHistory'] as const) {
    if (!finite(out[key]) || out[key] < 1) throw new RangeError(`${key} must be ≥ 1`);
  }
  if (!(out.weakEffortPct >= 0 && out.weakEffortPct < out.strongEffortPct && out.strongEffortPct <= 100)) {
    throw new RangeError('effort percentiles must satisfy 0 ≤ weak < strong ≤ 100');
  }
  out.windows = [...new Set((out.windows ?? []).map((w) => Math.round(w)))].filter((w) => w >= 2).sort((a, b) => a - b);
  if (!out.windows.includes(out.primaryWindow)) out.primaryWindow = out.windows[Math.floor(out.windows.length / 2)] ?? 3;
  resolveDisagreementConfig(out.disagreement);
  return out;
}

/* ───────────────────────── module 1: spatial ───────────────────────── */

export type Side3 = 'ABOVE' | 'BELOW' | 'INSIDE';
export type Migration = 'UP' | 'DOWN' | 'STABLE';

export interface DominantBox {
  price: number;
  low: number;
  high: number;
  /** The quantity that made it dominant (V, A, B, |D| or Strength). */
  value: number;
  /** Where the candle closed against this box. */
  close: Side3;
  /** Boxes sharing the maximum value (1 = no tie). Ties go to the box nearest the close, then the higher price. */
  tieCount: number;
}

export interface VolumeDistribution {
  /** Box entirely above the close: L(i) > C. */
  buyAbove: number;
  /** Box entirely below the close: H(i) < C. */
  buyBelow: number;
  /** Close inside the box: L(i) ≤ C ≤ H(i). */
  buyInside: number;
  sellAbove: number;
  sellBelow: number;
  sellInside: number;
  /** Shares of the side's own total; null when that side traded nothing. */
  buyAbovePct: number | null;
  buyBelowPct: number | null;
  buyInsidePct: number | null;
  sellAbovePct: number | null;
  sellBelowPct: number | null;
  sellInsidePct: number | null;
}

export interface SpatialConcentration {
  volumeCenter: number | null;
  buyCenter: number | null;
  sellCenter: number | null;
  /** |D|-weighted. */
  effortCenter: number | null;
  /** (Close − centre) / prior ATR. null without ATR or centre. */
  closeVsVolumeCenter: number | null;
  closeVsBuyCenter: number | null;
  closeVsSellCenter: number | null;
  closeVsEffortCenter: number | null;
  /** (BuyCenter − SellCenter) / prior ATR. */
  buySellSeparation: number | null;
  distribution: VolumeDistribution;
  dominant: {
    poc: DominantBox | null;
    maxBuy: DominantBox | null;
    maxSell: DominantBox | null;
    maxAbsDelta: DominantBox | null;
    strongestBuyDisagreement: DominantBox | null;
    strongestSellDisagreement: DominantBox | null;
  };
  /** Centre(t) − Centre(previous candle), price. null when either is undefined. */
  volumeMigration: number | null;
  buyMigration: number | null;
  sellMigration: number | null;
  effortMigration: number | null;
  /** Same, divided by prior ATR. */
  volumeMigrationAtr: number | null;
  buyMigrationAtr: number | null;
  sellMigrationAtr: number | null;
  effortMigrationAtr: number | null;
  /** STABLE when |migration| ≤ migrationStableAtr × ATR. */
  volumeMigrationDir: Migration | null;
}

function weightedCenter(boxes: DisagreementBox[], w: (b: DisagreementBox) => number): number | null {
  let num = 0;
  let den = 0;
  for (const b of boxes) {
    const x = w(b);
    if (!(x > 0)) continue;
    num += b.price * x;
    den += x;
  }
  return den > 0 ? clean(num / den) : null;
}

function sideOf(close: number, low: number, high: number): Side3 {
  if (close > high) return 'ABOVE';
  if (close < low) return 'BELOW';
  return 'INSIDE';
}

function dominantBox(boxes: DisagreementBox[], close: number, w: (b: DisagreementBox) => number): DominantBox | null {
  let max = 0;
  for (const b of boxes) max = Math.max(max, w(b));
  if (!(max > 0)) return null;
  const tied = boxes.filter((b) => w(b) === max);
  tied.sort((a, b) => Math.abs(a.price - close) - Math.abs(b.price - close) || b.price - a.price);
  const pick = tied[0]!;
  return { price: pick.price, low: pick.low, high: pick.high, value: max, close: sideOf(close, pick.low, pick.high), tieCount: tied.length };
}

function share(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null;
}

function perAtr(v: number | null, atr: number | null): number | null {
  return v == null || atr == null ? null : v / atr;
}

function diffOrNull(a: number | null | undefined, b: number | null | undefined): number | null {
  return finite(a) && finite(b) ? clean(a - b) : null;
}

export function spatialConcentration(
  dis: Pick<DisagreementCandle, 'boxes' | 'close'>,
  atr: number | null,
  prev: Pick<SpatialConcentration, 'volumeCenter' | 'buyCenter' | 'sellCenter' | 'effortCenter'> | null,
  config: Pick<MarketContextConfig, 'migrationStableAtr'> = MARKET_CONTEXT_DEFAULTS,
): SpatialConcentration {
  const boxes = dis.boxes;
  const close = dis.close;
  const volumeCenter = weightedCenter(boxes, (b) => b.volume);
  const buyCenter = weightedCenter(boxes, (b) => b.ask);
  const sellCenter = weightedCenter(boxes, (b) => b.bid);
  const effortCenter = weightedCenter(boxes, (b) => Math.abs(b.delta));
  const vs = (c: number | null) => (c == null || atr == null ? null : (close - c) / atr);

  let buyAbove = 0, buyBelow = 0, buyInside = 0, sellAbove = 0, sellBelow = 0, sellInside = 0;
  for (const b of boxes) {
    if (b.low > close) {
      buyAbove += b.ask;
      sellAbove += b.bid;
    } else if (b.high < close) {
      buyBelow += b.ask;
      sellBelow += b.bid;
    } else {
      buyInside += b.ask;
      sellInside += b.bid;
    }
  }
  const buyTotal = buyAbove + buyBelow + buyInside;
  const sellTotal = sellAbove + sellBelow + sellInside;

  const volumeMigration = diffOrNull(volumeCenter, prev?.volumeCenter);
  const volumeMigrationAtr = perAtr(volumeMigration, atr);
  let volumeMigrationDir: Migration | null = null;
  if (volumeMigration != null) {
    const band = atr == null ? 0 : config.migrationStableAtr * atr;
    volumeMigrationDir = Math.abs(volumeMigration) <= band ? 'STABLE' : volumeMigration > 0 ? 'UP' : 'DOWN';
  }
  const buyMigration = diffOrNull(buyCenter, prev?.buyCenter);
  const sellMigration = diffOrNull(sellCenter, prev?.sellCenter);
  const effortMigration = diffOrNull(effortCenter, prev?.effortCenter);

  return {
    volumeCenter,
    buyCenter,
    sellCenter,
    effortCenter,
    closeVsVolumeCenter: vs(volumeCenter),
    closeVsBuyCenter: vs(buyCenter),
    closeVsSellCenter: vs(sellCenter),
    closeVsEffortCenter: vs(effortCenter),
    buySellSeparation: buyCenter == null || sellCenter == null || atr == null ? null : (buyCenter - sellCenter) / atr,
    distribution: {
      buyAbove, buyBelow, buyInside, sellAbove, sellBelow, sellInside,
      buyAbovePct: share(buyAbove, buyTotal),
      buyBelowPct: share(buyBelow, buyTotal),
      buyInsidePct: share(buyInside, buyTotal),
      sellAbovePct: share(sellAbove, sellTotal),
      sellBelowPct: share(sellBelow, sellTotal),
      sellInsidePct: share(sellInside, sellTotal),
    },
    dominant: {
      poc: dominantBox(boxes, close, (b) => b.volume),
      maxBuy: dominantBox(boxes, close, (b) => b.ask),
      maxSell: dominantBox(boxes, close, (b) => b.bid),
      maxAbsDelta: dominantBox(boxes, close, (b) => Math.abs(b.delta)),
      strongestBuyDisagreement: dominantBox(boxes, close, (b) => (b.classification === 'BUY_DISAGREEMENT' ? b.strength : 0)),
      strongestSellDisagreement: dominantBox(boxes, close, (b) => (b.classification === 'SELL_DISAGREEMENT' ? b.strength : 0)),
    },
    volumeMigration,
    buyMigration,
    sellMigration,
    effortMigration,
    volumeMigrationAtr,
    buyMigrationAtr: perAtr(buyMigration, atr),
    sellMigrationAtr: perAtr(sellMigration, atr),
    effortMigrationAtr: perAtr(effortMigration, atr),
    volumeMigrationDir,
  };
}

/* ──────────────────────── module 2: territory ──────────────────────── */

/** Raw retention, never clipped: (close − origin) / (destination − origin). */
export function territoryRetention(origin: number, destination: number, close: number): number | null {
  const movement = destination - origin;
  if (!finite(movement) || movement === 0 || !finite(close)) return null;
  return clean((close - origin) / movement);
}

export type EffortLevel = 'LOW' | 'NORMAL' | 'HIGH';
export type ReferenceMethod = 'PREVIOUS' | 'EXPANSION';

export interface TerritoryRef {
  method: ReferenceMethod;
  /** Time of the reference candle. Fixed while it is the reference. */
  refTime: number;
  origin: number;
  destination: number;
  movement: number;
  /** sign(Movement). */
  direction: 1 | -1;
  retention: number;
  retracement: number;
  /** Retention(t) − Retention(t−1) on the same reference; null otherwise. */
  retentionChange: number | null;
  supportingEffort: number;
  opposingEffort: number;
  /** Since the reference candle closed (this candle included). */
  cumSupporting: number;
  cumOpposing: number;
  /** Candles since the reference candle (1 = the next candle). */
  barsSince: number;
  /** Percentile of opposing effort against prior completed |Δ|. null without history. */
  opposingPct: number | null;
  opposingLevel: EffortLevel | null;
  /** Lowest retention of any close since the reference (this candle included). */
  minRetention: number;
  /** A close since the reference went at or past the origin (retention ≤ 0). */
  originErased: boolean;
  /** Candles since the reference with NORMAL / HIGH opposing effort whose close kept retention > 0. */
  failedEraseAttempts: number;
  flags: {
    strongOpposingHighRetention: boolean;
    strongOpposingFallingRetention: boolean;
    weakOpposingLargeLoss: boolean;
    risingSupportLimitedExpansion: boolean;
  };
}

export interface StructuralProgress {
  internalResponse: number;
  structuralResponse: number | null;
  bodyCenter: number;
  bodyMigration: number | null;
  internalResponseAtr: number | null;
  structuralResponseAtr: number | null;
  bodyMigrationAtr: number | null;
  higherHigh: boolean | null;
  higherLow: boolean | null;
  lowerHigh: boolean | null;
  lowerLow: boolean | null;
  /** Price traded beyond the previous high / low (wick or close). */
  breachedPrevHigh: boolean | null;
  breachedPrevLow: boolean | null;
  /** Closed beyond the previous boundary. */
  acceptedAbove: boolean | null;
  acceptedBelow: boolean | null;
  /** Breached the previous boundary but closed back inside: wick penetration only. */
  failedBreakUp: boolean | null;
  failedBreakDown: boolean | null;
}

/* ─────────────────────── module 3: sequential ─────────────────────── */

export const CONTEXT_FEATURES = [
  'delta',
  'normalizedEffort',
  'internalResponse',
  'structuralResponse',
  'buyDisagreementRatio',
  'sellDisagreementRatio',
  'disagreementBalance',
  'volumeCenter',
  'buyCenter',
  'sellCenter',
  'effortCenter',
  'volumeMigration',
  'buyMigration',
  'sellMigration',
  'effortMigration',
  'territoryRetention',
  'retentionChange',
  'opposingEffort',
  'bodyMigration',
] as const;
export type ContextFeature = (typeof CONTEXT_FEATURES)[number];
export type ContextVector = Record<ContextFeature, number | null>;

export interface FeatureWindowStats {
  /** Valid (non-null) observations in the window. */
  valid: number;
  last: number | null;
  diff1: number | null;
  diff2: number | null;
  mean: number | null;
  std: number | null;
  /** Least-squares slope per candle, nulls skipped, order kept. */
  slope: number | null;
  /** Consecutive positive / negative first differences ending at the latest candle. */
  risingRun: number;
  fallingRun: number;
  /** Share of valid first differences with the sign of the latest one. */
  directionalPersistence: number | null;
  /** Sign changes between consecutive non-zero values. */
  signReversals: number;
}

export type PatternId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H';
export type ConditionStatus = 'MATCH' | 'CONTRA' | 'NEUTRAL' | 'NA';
export type ContextState =
  | 'ISOLATED'
  | 'EMERGING'
  | 'PERSISTENT'
  | 'STRENGTHENING'
  | 'WEAKENING'
  | 'REVERSING'
  | 'CONFLICTING'
  | 'INSUFFICIENT_DATA'
  | 'NONE';

export interface PatternCondition {
  id: string;
  text: string;
  status: ConditionStatus;
  value: number | null;
}

export interface PatternWindowResult {
  window: number;
  conditions: PatternCondition[];
  matching: number;
  contradicting: number;
  evaluable: number;
  /** Candles in the window meeting the pattern's per-candle condition. */
  matchingCandles: number;
  /** Candles in the window where that condition could be evaluated. */
  validCandles: number;
  persistence: number | null;
  /** Consecutive matching candles ending at the latest one. */
  run: number;
  state: ContextState;
  /** State of the same pattern and window on the previous completed candle. */
  previousState: ContextState | null;
}

export interface PatternResult {
  id: PatternId;
  name: string;
  windows: Record<number, PatternWindowResult>;
  /** Windows whose every evaluable condition matched / windows with data. */
  windowAgreement: { full: number; evaluated: number };
  /** previous → current state on the primary window. */
  transition: string;
}

export interface SequentialContext {
  vector: ContextVector;
  features: Record<number, Record<ContextFeature, FeatureWindowStats> | null>;
  patterns: Record<PatternId, PatternResult>;
  /**
   * Most notable pattern on the primary window, or null. A pattern whose own
   * conditions conflict is never the headline; it stays visible in `patterns`.
   */
  headline: { id: PatternId; name: string; short: string; state: ContextState } | null;
  /**
   * Overall context on the primary window: CONFLICTING when a bullish pattern
   * (C or E) and a bearish one (D or F) are active together, otherwise the
   * headline's state, or NONE.
   */
  context: ContextState;
}

/* ─────────────────────────── row assembly ─────────────────────────── */

export interface MarketContextRow {
  time: number;
  index: number;
  provisional: boolean;
  open: number;
  high: number;
  low: number;
  close: number;
  atr: number | null;
  delta: number;
  totalVolume: number;
  /** Δ / total volume, in [−1, 1]. null when no volume. */
  normalizedEffort: number | null;
  /** Percentile of |Δ| against prior completed candles. */
  effortPct: number | null;
  /** Median |Δ| of prior completed candles; normalizer for effort features. */
  effortScale: number | null;
  /** This candle's |close − open| ≥ expansionBodyAtr × ATR (known at its close). */
  isExpansion: boolean;
  buyDisagreementRatio: number | null;
  sellDisagreementRatio: number | null;
  disagreementBalance: number | null;
  totalDisagreementRatio: number | null;
  spatial: SpatialConcentration;
  territory: { previous: TerritoryRef | null; expansion: TerritoryRef | null };
  structure: StructuralProgress;
  /** Completed candles only. */
  sequence: SequentialContext | null;
}

export interface MarketContextBar extends DisagreementBarInput {
  high: number;
  low: number;
  totalBuy?: number;
  totalSell?: number;
}

const PATTERN_NAMES: Record<PatternId, { name: string; short: string }> = {
  A: { name: 'Increasing buying disagreement', short: 'BUY DIS ↑' },
  B: { name: 'Increasing selling disagreement', short: 'SELL DIS ↑' },
  C: { name: 'Bullish territory retention', short: 'BULL HOLD' },
  D: { name: 'Bearish territory retention', short: 'BEAR HOLD' },
  E: { name: 'Increasing bullish effectiveness', short: 'BULL EFF ↑' },
  F: { name: 'Increasing bearish effectiveness', short: 'BEAR EFF ↑' },
  G: { name: 'Structural failure', short: 'STRUCT FAIL' },
  H: { name: 'Context transition', short: 'TRANSITION' },
};

export const PATTERN_IDS: PatternId[] = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

function percentileOf(value: number, prior: number[]): number | null {
  if (!prior.length) return null;
  let le = 0;
  for (const p of prior) if (p <= value) le++;
  return (le / prior.length) * 100;
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

function effortLevel(pct: number | null, value: number, cfg: MarketContextConfig): EffortLevel | null {
  if (value <= 0) return 'LOW';
  if (pct == null) return null;
  if (pct >= cfg.strongEffortPct) return 'HIGH';
  if (pct <= cfg.weakEffortPct) return 'LOW';
  return 'NORMAL';
}

function structure(bar: MarketContextBar, prev: MarketContextBar | null, atr: number | null): StructuralProgress {
  const internal = clean(bar.close - bar.open);
  const bodyCenter = (bar.open + bar.close) / 2;
  const structural = prev ? clean(bar.close - prev.close) : null;
  const bodyMigration = prev ? clean(bodyCenter - (prev.open + prev.close) / 2) : null;
  const has = !!prev;
  return {
    internalResponse: internal,
    structuralResponse: structural,
    bodyCenter,
    bodyMigration,
    internalResponseAtr: perAtr(internal, atr),
    structuralResponseAtr: perAtr(structural, atr),
    bodyMigrationAtr: perAtr(bodyMigration, atr),
    higherHigh: has ? bar.high > prev!.high : null,
    higherLow: has ? bar.low > prev!.low : null,
    lowerHigh: has ? bar.high < prev!.high : null,
    lowerLow: has ? bar.low < prev!.low : null,
    breachedPrevHigh: has ? bar.high > prev!.high : null,
    breachedPrevLow: has ? bar.low < prev!.low : null,
    acceptedAbove: has ? bar.close > prev!.high : null,
    acceptedBelow: has ? bar.close < prev!.low : null,
    failedBreakUp: has ? bar.high > prev!.high && bar.close <= prev!.high : null,
    failedBreakDown: has ? bar.low < prev!.low && bar.close >= prev!.low : null,
  };
}

function minMove(atr: number | null, cfg: MarketContextConfig): number {
  return Math.max(cfg.minDisplacementAbs, atr == null ? 0 : cfg.minDisplacementAtr * atr);
}

interface RefSource {
  time: number;
  open: number;
  close: number;
}

function territoryRef(
  method: ReferenceMethod,
  ref: RefSource,
  close: number,
  delta: number,
  prevSame: TerritoryRef | null,
  effortBaseline: number[],
  enoughHistory: boolean,
  cfg: MarketContextConfig,
): TerritoryRef | null {
  const movement = clean(ref.close - ref.open);
  const retention = territoryRetention(ref.open, ref.close, close);
  if (retention == null) return null;
  const direction: 1 | -1 = movement > 0 ? 1 : -1;
  const supporting = Math.max(0, direction * delta);
  const opposing = Math.max(0, -direction * delta);
  const same = prevSame && prevSame.refTime === ref.time ? prevSame : null;
  const opposingPct = enoughHistory ? percentileOf(opposing, effortBaseline) : null;
  const opposingLevel = effortLevel(opposingPct, opposing, cfg);
  const retentionChange = same ? clean(retention - same.retention) : null;
  const minRetention = same ? Math.min(same.minRetention, retention) : retention;
  const attempt = opposing > 0 && opposingLevel != null && opposingLevel !== 'LOW' && retention > 0 ? 1 : 0;
  const strongOpp = opposingLevel === 'HIGH';
  const weakOpp = opposingLevel === 'LOW';
  const supportingRising = same ? supporting > same.supportingEffort : false;
  return {
    method,
    refTime: ref.time,
    origin: ref.open,
    destination: ref.close,
    movement,
    direction,
    retention,
    retracement: clean(1 - retention),
    retentionChange,
    supportingEffort: supporting,
    opposingEffort: opposing,
    cumSupporting: (same?.cumSupporting ?? 0) + supporting,
    cumOpposing: (same?.cumOpposing ?? 0) + opposing,
    barsSince: (same?.barsSince ?? 0) + 1,
    opposingPct,
    opposingLevel,
    minRetention,
    originErased: minRetention <= 0,
    failedEraseAttempts: (same?.failedEraseAttempts ?? 0) + attempt,
    flags: {
      strongOpposingHighRetention: strongOpp && retention >= cfg.retainMin,
      strongOpposingFallingRetention: strongOpp && retentionChange != null && retentionChange < 0,
      weakOpposingLargeLoss: weakOpp && retentionChange != null && retentionChange <= -cfg.retainMin,
      risingSupportLimitedExpansion: supportingRising && retentionChange != null && retentionChange <= 0,
    },
  };
}

/* ───────────────────────── sequential helpers ───────────────────────── */

function slope(values: Array<number | null>): number | null {
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  values.forEach((y, x) => {
    if (y == null || !Number.isFinite(y)) return;
    n++;
    sx += x;
    sy += y;
    sxx += x * x;
    sxy += x * y;
  });
  if (n < 2) return null;
  const den = n * sxx - sx * sx;
  return den === 0 ? null : (n * sxy - sx * sy) / den;
}

function mean(xs: Array<number | null>): number | null {
  const v = xs.filter(finite);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

export function featureWindowStats(values: Array<number | null>): FeatureWindowStats {
  const v = values.filter(finite);
  const m = mean(v);
  const std = v.length >= 2 && m != null ? Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1)) : null;
  const diffs: number[] = [];
  for (let i = 1; i < v.length; i++) diffs.push(v[i]! - v[i - 1]!);
  let risingRun = 0;
  let fallingRun = 0;
  for (let i = diffs.length - 1; i >= 0 && diffs[i]! > 0; i--) risingRun++;
  for (let i = diffs.length - 1; i >= 0 && diffs[i]! < 0; i--) fallingRun++;
  const lastDiff = diffs[diffs.length - 1];
  const nonZero = diffs.filter((d) => d !== 0);
  const directionalPersistence = lastDiff == null || lastDiff === 0 || !nonZero.length
    ? null
    : nonZero.filter((d) => Math.sign(d) === Math.sign(lastDiff)).length / nonZero.length;
  let signReversals = 0;
  let lastSign = 0;
  for (const x of v) {
    const s = Math.sign(x);
    if (s === 0) continue;
    if (lastSign !== 0 && s !== lastSign) signReversals++;
    lastSign = s;
  }
  return {
    valid: v.length,
    last: v.length ? v[v.length - 1]! : null,
    diff1: diffs.length ? diffs[diffs.length - 1]! : null,
    diff2: diffs.length >= 2 ? diffs[diffs.length - 1]! - diffs[diffs.length - 2]! : null,
    mean: m,
    std,
    slope: slope(values),
    risingRun,
    fallingRun,
    directionalPersistence,
    signReversals,
  };
}

function frac(xs: Array<number | null>, pred: (x: number) => boolean): number | null {
  const v = xs.filter(finite);
  return v.length ? v.filter(pred).length / v.length : null;
}

function cond(id: string, text: string, status: ConditionStatus, value: number | null): PatternCondition {
  return { id, text, status, value: value == null || !Number.isFinite(value) ? null : value };
}

/** MATCH above +eps, CONTRA below −eps (flip for decreasing conditions); NA when undefined. */
function slopeCond(id: string, text: string, s: number | null, eps: number, want: 1 | -1): PatternCondition {
  if (s == null) return cond(id, text, 'NA', null);
  if (want * s > eps) return cond(id, text, 'MATCH', s);
  if (want * s < -eps) return cond(id, text, 'CONTRA', s);
  return cond(id, text, 'NEUTRAL', s);
}

const ACTIVE: ContextState[] = ['EMERGING', 'PERSISTENT', 'STRENGTHENING'];

/**
 * Deterministic state of one pattern on one window.
 *
 *   INSUFFICIENT_DATA  fewer than N valid candles, or fewer than 3 evaluable conditions
 *   REVERSING          CONTRA outnumbers MATCH and the previous state was active
 *   CONFLICTING        at least one CONTRA, and MATCH covers at least half of the evaluable conditions
 *   full match (every evaluable condition MATCH, none CONTRA):
 *     ISOLATED         at most one candle in the window meets the per-candle condition
 *     STRENGTHENING    persistence ≥ persistenceMin and (persistence, run) rose from an active previous state
 *     PERSISTENT       persistence ≥ persistenceMin
 *     EMERGING         otherwise
 *   WEAKENING          not a full match, no CONTRA majority, previous state active
 *   NONE               no evidence for the pattern
 */
export function classifyContextState(
  r: Pick<PatternWindowResult, 'window' | 'matching' | 'contradicting' | 'evaluable' | 'matchingCandles' | 'persistence' | 'run'>,
  validWindowCandles: number,
  prev: Pick<PatternWindowResult, 'state' | 'persistence' | 'run'> | null,
  persistenceMin: number,
): ContextState {
  if (validWindowCandles < r.window || r.evaluable < 3) return 'INSUFFICIENT_DATA';
  const prevActive = !!prev && ACTIVE.includes(prev.state);
  if (r.contradicting > r.matching) return prevActive ? 'REVERSING' : 'NONE';
  if (r.contradicting > 0) {
    // Real conflict needs real support: at least half the evaluable conditions match.
    if (r.matching * 2 >= r.evaluable) return 'CONFLICTING';
    return prevActive ? 'WEAKENING' : 'NONE';
  }
  const full = r.matching === r.evaluable && r.contradicting === 0;
  if (full) {
    if (r.matchingCandles <= 1) return 'ISOLATED';
    const p = r.persistence ?? 0;
    if (p >= persistenceMin) {
      const score = p * r.window + r.run;
      const prevScore = prev ? (prev.persistence ?? 0) * r.window + prev.run : -Infinity;
      return prevActive && score > prevScore ? 'STRENGTHENING' : 'PERSISTENT';
    }
    return 'EMERGING';
  }
  return prevActive ? 'WEAKENING' : 'NONE';
}

interface WinRow {
  row: MarketContextRow;
  v: ContextVector;
}

function candleMatches(id: PatternId, w: WinRow, cfg: MarketContextConfig): boolean | null {
  const r = w.row;
  const s = r.spatial;
  const exp = r.territory.expansion;
  switch (id) {
    case 'A':
      if (r.buyDisagreementRatio == null || s.closeVsBuyCenter == null) return null;
      return r.delta > 0 && r.buyDisagreementRatio >= cfg.disagreementMinRatio && s.closeVsBuyCenter <= cfg.centerTolAtr;
    case 'B':
      if (r.sellDisagreementRatio == null || s.closeVsSellCenter == null) return null;
      return r.delta < 0 && r.sellDisagreementRatio >= cfg.disagreementMinRatio && s.closeVsSellCenter >= -cfg.centerTolAtr;
    case 'C':
      if (!exp) return null;
      return exp.direction === 1 && exp.opposingEffort > 0 && exp.retention >= cfg.retainMin;
    case 'D':
      if (!exp) return null;
      return exp.direction === -1 && exp.opposingEffort > 0 && exp.retention >= cfg.retainMin;
    case 'E':
      if (r.structure.structuralResponse == null || s.volumeMigration == null) return null;
      return r.structure.structuralResponse > 0 && s.volumeMigration > 0;
    case 'F':
      if (r.structure.structuralResponse == null || s.volumeMigration == null) return null;
      return r.structure.structuralResponse < 0 && s.volumeMigration < 0;
    case 'G':
      if (r.structure.failedBreakUp == null) return null;
      return !!(r.structure.failedBreakUp || r.structure.failedBreakDown);
    case 'H':
      return null; // filled by the caller: needs the previous body migration.
    default:
      return null;
  }
}

/** Retention / opposing effort on candles that share the latest candle's expansion reference; null elsewhere. */
function sameRef(win: WinRow[], pick: (t: TerritoryRef) => number | null): Array<number | null> {
  const ref = win[win.length - 1]!.row.territory.expansion;
  return win.map((w) => {
    const t = w.row.territory.expansion;
    return ref && t && t.refTime === ref.refTime ? pick(t) : null;
  });
}

function patternConditions(id: PatternId, win: WinRow[], cfg: MarketContextConfig): PatternCondition[] {
  const last = win[win.length - 1]!.row;
  const atr = last.atr;
  const eps = cfg.slopeEps;
  const epsA = cfg.slopeEpsAtr;
  const pMin = cfg.persistenceMin;
  const col = (f: ContextFeature) => win.map((w) => w.v[f]);
  const atrCol = (f: ContextFeature) => win.map((w) => (w.v[f] == null || w.row.atr == null ? null : w.v[f]! / w.row.atr));
  const scaled = (f: (r: MarketContextRow) => number) =>
    win.map((w) => (w.row.effortScale && w.row.effortScale > 0 ? f(w.row) / w.row.effortScale : null));
  const exp = last.territory.expansion;

  switch (id) {
    case 'A':
    case 'B': {
      const side = id === 'A' ? 1 : -1;
      const pWith = frac(col('delta'), (d) => side * d > 0);
      const pAgainst = frac(col('delta'), (d) => side * d < 0);
      const effort = pWith == null
        ? cond('effort', side > 0 ? 'positive effort persists' : 'negative effort persists', 'NA', null)
        : pWith >= pMin
          ? cond('effort', side > 0 ? 'positive effort persists' : 'negative effort persists', 'MATCH', pWith)
          : (pAgainst ?? 0) >= pMin
            ? cond('effort', side > 0 ? 'positive effort persists' : 'negative effort persists', 'CONTRA', pWith)
            : cond('effort', side > 0 ? 'positive effort persists' : 'negative effort persists', 'NEUTRAL', pWith);
      const disSlope = slope(col(side > 0 ? 'buyDisagreementRatio' : 'sellDisagreementRatio'));
      const prog = slope(atrCol('structuralResponse'));
      const vs = win.map((w) => (side > 0 ? w.row.spatial.closeVsBuyCenter : w.row.spatial.closeVsSellCenter));
      const vsLast = vs[vs.length - 1] ?? null;
      const vsSlope = slope(vs);
      const centerText = side > 0 ? 'close struggles above buying centre' : 'close struggles below selling centre';
      let center: PatternCondition;
      if (vsLast == null) center = cond('center', centerText, 'NA', null);
      else if (side * vsLast <= cfg.centerTolAtr || (vsSlope != null && side * vsSlope < -epsA)) center = cond('center', centerText, 'MATCH', vsLast);
      else if (vsSlope != null && side * vsSlope >= 0) center = cond('center', centerText, 'CONTRA', vsLast);
      else center = cond('center', centerText, 'NEUTRAL', vsLast);
      return [
        effort,
        slopeCond('disagreement', side > 0 ? 'buying disagreement increases' : 'selling disagreement increases', disSlope, eps, 1),
        slopeCond('progress', side > 0 ? 'upward progress deteriorates' : 'downward progress deteriorates', prog, epsA, side > 0 ? -1 : 1),
        center,
      ];
    }
    case 'C':
    case 'D': {
      const dir = id === 'C' ? 1 : -1;
      const label = dir > 0 ? 'bullish' : 'bearish';
      const exists = !exp
        ? cond('reference', `previous ${label} expansion exists`, 'NA', null)
        : cond('reference', `previous ${label} expansion exists`, exp.direction === dir ? 'MATCH' : 'CONTRA', exp.movement);
      if (!exp || exp.direction !== dir) {
        return [
          exists,
          cond('opposing', `opposing ${dir > 0 ? 'selling' : 'buying'} effort increases`, 'NA', null),
          cond('retained', `significant ${label} territory remains`, 'NA', null),
          cond('origin', `${dir > 0 ? 'sellers' : 'buyers'} fail to erase the origin`, 'NA', null),
        ];
      }
      const opp = sameRef(win, (t) => t.opposingEffort);
      const oppScaled = opp.map((o, i) => (o == null || !win[i]!.row.effortScale ? null : o / win[i]!.row.effortScale!));
      return [
        exists,
        slopeCond('opposing', `opposing ${dir > 0 ? 'selling' : 'buying'} effort increases`, slope(oppScaled), eps, 1),
        cond('retained', `significant ${label} territory remains`, exp.retention >= cfg.retainMin ? 'MATCH' : 'CONTRA', exp.retention),
        cond('origin', `${dir > 0 ? 'sellers' : 'buyers'} fail to erase the origin`, exp.originErased ? 'CONTRA' : 'MATCH', exp.minRetention),
      ];
    }
    case 'E':
    case 'F': {
      const dir = id === 'E' ? 1 : -1;
      const label = dir > 0 ? 'bullish' : 'bearish';
      const prog = slope(atrCol('structuralResponse'));
      const effort = slope(scaled((r) => Math.max(0, dir * r.delta)));
      const vc = atr == null ? null : slope(win.map((w) => (w.row.spatial.volumeCenter == null ? null : w.row.spatial.volumeCenter / atr)));
      let terr: PatternCondition;
      const tText = `previous ${label} territory intact`;
      if (!exp || exp.direction !== dir) terr = cond('territory', tText, 'NA', null);
      else if (exp.retention >= cfg.retainMin) terr = cond('territory', tText, 'MATCH', exp.retention);
      else if (exp.retention <= 0) terr = cond('territory', tText, 'CONTRA', exp.retention);
      else terr = cond('territory', tText, 'NEUTRAL', exp.retention);
      const eText = dir > 0 ? 'positive effort stable or decreasing' : 'selling effort stable or decreasing';
      return [
        slopeCond('progress', `${dir > 0 ? 'upward' : 'downward'} progress increases`, prog, epsA, dir as 1 | -1),
        effort == null ? cond('effort', eText, 'NA', null) : cond('effort', eText, effort <= eps ? 'MATCH' : 'CONTRA', effort),
        slopeCond('migration', `volume centre migrates ${dir > 0 ? 'up' : 'down'}`, vc, epsA, dir as 1 | -1),
        terr,
      ];
    }
    case 'G': {
      const effort = slope(scaled((r) => Math.abs(r.delta)));
      const tests = boundaryTests(win, cfg);
      const minTests = Math.max(2, Math.ceil(win.length * 0.3));
      const testCond = tests == null
        ? cond('tests', 'price repeatedly tests the same boundary', 'NA', null)
        : cond('tests', `price repeatedly tests the ${tests.side === 1 ? 'high' : 'low'} boundary`, tests.count >= minTests ? 'MATCH' : 'NEUTRAL', tests.count);
      let accept: PatternCondition;
      const aText = 'closes fail to establish new territory';
      if (tests == null) accept = cond('acceptance', aText, 'NA', null);
      else if (tests.lastAccepted) accept = cond('acceptance', aText, 'CONTRA', tests.acceptances);
      else if (tests.acceptances === 0) accept = cond('acceptance', aText, 'MATCH', 0);
      else accept = cond('acceptance', aText, 'NEUTRAL', tests.acceptances);
      return [
        slopeCond('effort', 'aggressive effort increases', effort, eps, 1),
        testCond,
        accept,
        slopeCond('disagreement', 'directional disagreement increases', slope(win.map((w) => w.row.totalDisagreementRatio)), eps, 1),
      ];
    }
    case 'H': {
      const h = Math.floor(win.length / 2);
      const first = win.slice(0, h);
      const second = win.slice(h);
      const sAtr = (ws: WinRow[]) => ws.map((w) => (w.v.structuralResponse == null || w.row.atr == null ? null : w.v.structuralResponse / w.row.atr));
      const sumFirst = sAtr(first).filter(finite).reduce((a, b) => a + b, 0);
      const d = Math.sign(sumFirst);
      if (!d || !first.length) {
        return [
          cond('effectiveness', 'previous directional effectiveness deteriorates', 'NA', null),
          cond('balance', 'disagreement balance changes direction', 'NA', null),
          cond('body', 'body migration changes direction', 'NA', null),
          cond('migration', 'volume centre turns against the prior direction', 'NA', null),
        ];
      }
      const eff1 = mean(sAtr(first).map((x) => (x == null ? null : d * x)));
      const eff2 = mean(sAtr(second).map((x) => (x == null ? null : d * x)));
      const effDiff = eff1 == null || eff2 == null ? null : eff2 - eff1;
      const flip = (a: number | null, b: number | null, minAbs = 0): ConditionStatus => {
        if (a == null || b == null || Math.abs(a) <= minAbs || Math.abs(b) <= minAbs) return a == null || b == null ? 'NA' : 'NEUTRAL';
        return Math.sign(a) !== Math.sign(b) ? 'MATCH' : 'CONTRA';
      };
      const db1 = mean(first.map((w) => w.v.disagreementBalance));
      const db2 = mean(second.map((w) => w.v.disagreementBalance));
      const bm1 = mean(first.map((w) => w.v.bodyMigration));
      const bm2 = mean(second.map((w) => w.v.bodyMigration));
      const vm2 = mean(second.map((w) => w.v.volumeMigration));
      return [
        effDiff == null
          ? cond('effectiveness', 'previous directional effectiveness deteriorates', 'NA', null)
          : cond('effectiveness', 'previous directional effectiveness deteriorates', effDiff < -epsA ? 'MATCH' : effDiff > epsA ? 'CONTRA' : 'NEUTRAL', effDiff),
        cond('balance', 'disagreement balance changes direction', flip(db1, db2, eps), db2),
        cond('body', 'body migration changes direction', flip(bm1, bm2), bm2),
        vm2 == null
          ? cond('migration', 'volume centre turns against the prior direction', 'NA', null)
          : cond('migration', 'volume centre turns against the prior direction', Math.sign(vm2) === -d ? 'MATCH' : Math.sign(vm2) === d ? 'CONTRA' : 'NEUTRAL', vm2),
      ];
    }
    default:
      return [];
  }
}

/** Which window extreme price keeps returning to, and whether closes accepted beyond it. */
function boundaryTests(win: WinRow[], cfg: MarketContextConfig): { side: 1 | -1; count: number; acceptances: number; lastAccepted: boolean } | null {
  const atr = win[win.length - 1]!.row.atr;
  if (atr == null || win.length < 2) return null;
  const tol = cfg.boundaryTolAtr * atr;
  const highs = win.map((w) => w.row.high);
  const lows = win.map((w) => w.row.low);
  const hi = Math.max(...highs);
  const lo = Math.min(...lows);
  const hiTests = highs.map((h) => h >= hi - tol);
  const loTests = lows.map((l) => l <= lo + tol);
  const hiCount = hiTests.filter(Boolean).length;
  const loCount = loTests.filter(Boolean).length;
  let side: 1 | -1;
  if (hiCount !== loCount) side = hiCount > loCount ? 1 : -1;
  else side = hiTests.lastIndexOf(true) >= loTests.lastIndexOf(true) ? 1 : -1;
  let acceptances = 0;
  let lastAccepted = false;
  for (let k = 1; k < win.length; k++) {
    const before = win.slice(0, k);
    const accepted = side === 1
      ? win[k]!.row.close > Math.max(...before.map((w) => w.row.high))
      : win[k]!.row.close < Math.min(...before.map((w) => w.row.low));
    if (accepted) acceptances++;
    if (k === win.length - 1) lastAccepted = accepted;
  }
  return { side, count: side === 1 ? hiCount : loCount, acceptances, lastAccepted };
}

const STATE_RANK: Record<ContextState, number> = {
  STRENGTHENING: 6,
  PERSISTENT: 5,
  REVERSING: 4,
  WEAKENING: 3,
  EMERGING: 2,
  ISOLATED: 1,
  CONFLICTING: 0,
  NONE: 0,
  INSUFFICIENT_DATA: 0,
};

function vectorOf(row: MarketContextRow): ContextVector {
  const s = row.spatial;
  const exp = row.territory.expansion ?? row.territory.previous;
  return {
    delta: row.delta,
    normalizedEffort: row.normalizedEffort,
    internalResponse: row.structure.internalResponse,
    structuralResponse: row.structure.structuralResponse,
    buyDisagreementRatio: row.buyDisagreementRatio,
    sellDisagreementRatio: row.sellDisagreementRatio,
    disagreementBalance: row.disagreementBalance,
    volumeCenter: s.volumeCenter,
    buyCenter: s.buyCenter,
    sellCenter: s.sellCenter,
    effortCenter: s.effortCenter,
    volumeMigration: s.volumeMigration,
    buyMigration: s.buyMigration,
    sellMigration: s.sellMigration,
    effortMigration: s.effortMigration,
    territoryRetention: exp?.retention ?? null,
    retentionChange: exp?.retentionChange ?? null,
    opposingEffort: exp?.opposingEffort ?? null,
    bodyMigration: row.structure.bodyMigration,
  };
}

/**
 * Sequential context for `completed[i]`, using completed[0..i] only. `prevSeq` is
 * the previous completed candle's context (for states and transitions).
 */
export function sequentialContext(
  completed: MarketContextRow[],
  i: number,
  prevSeq: SequentialContext | null,
  config: Partial<MarketContextConfig> | MarketContextConfig = {},
): SequentialContext {
  const cfg = resolveMarketContextConfig(config);
  const row = completed[i]!;
  const vector = vectorOf(row);
  const features: SequentialContext['features'] = {};
  const patterns = {} as Record<PatternId, PatternResult>;
  for (const id of PATTERN_IDS) {
    patterns[id] = { id, name: PATTERN_NAMES[id].name, windows: {}, windowAgreement: { full: 0, evaluated: 0 }, transition: '' };
  }
  for (const n of cfg.windows) {
    if (i + 1 < n) {
      features[n] = null;
      for (const id of PATTERN_IDS) {
        const prevW = prevSeq?.patterns[id]?.windows[n] ?? null;
        patterns[id].windows[n] = {
          window: n, conditions: [], matching: 0, contradicting: 0, evaluable: 0,
          matchingCandles: 0, validCandles: 0, persistence: null, run: 0,
          state: 'INSUFFICIENT_DATA', previousState: prevW?.state ?? null,
        };
      }
      continue;
    }
    const slice = completed.slice(i + 1 - n, i + 1);
    const win: WinRow[] = slice.map((r) => ({ row: r, v: r === row ? vector : (r.sequence?.vector ?? vectorOf(r)) }));
    const fs = {} as Record<ContextFeature, FeatureWindowStats>;
    for (const f of CONTEXT_FEATURES) fs[f] = featureWindowStats(win.map((w) => w.v[f]));
    features[n] = fs;
    const validWindowCandles = win.filter((w) => w.row.atr != null && w.row.totalVolume > 0).length;

    for (const id of PATTERN_IDS) {
      const conditions = patternConditions(id, win, cfg);
      const matching = conditions.filter((c) => c.status === 'MATCH').length;
      const contradicting = conditions.filter((c) => c.status === 'CONTRA').length;
      const evaluable = conditions.filter((c) => c.status !== 'NA').length;
      const marks: Array<boolean | null> = win.map((w, k) => {
        if (id !== 'H') return candleMatches(id, w, cfg);
        const prevBm = k > 0 ? win[k - 1]!.v.bodyMigration : null;
        const bm = w.v.bodyMigration;
        if (prevBm == null || bm == null) return null;
        return bm !== 0 && prevBm !== 0 && Math.sign(bm) !== Math.sign(prevBm);
      });
      const valid = marks.filter((m) => m != null).length;
      const hits = marks.filter((m) => m === true).length;
      let run = 0;
      for (let k = marks.length - 1; k >= 0 && marks[k] === true; k--) run++;
      const prevW = prevSeq?.patterns[id]?.windows[n] ?? null;
      const base = {
        window: n,
        conditions,
        matching,
        contradicting,
        evaluable,
        matchingCandles: hits,
        validCandles: valid,
        persistence: valid ? hits / valid : null,
        run,
      };
      let state = classifyContextState(base, validWindowCandles, prevW, cfg.persistenceMin);
      // C / D only apply after an expansion in their own direction; an opposite one ends them.
      if ((id === 'C' || id === 'D') && conditions[0]?.status === 'CONTRA') {
        state = prevW && ACTIVE.includes(prevW.state) ? 'REVERSING' : 'NONE';
      }
      patterns[id].windows[n] = { ...base, state, previousState: prevW?.state ?? null };
      if (state !== 'INSUFFICIENT_DATA') {
        patterns[id].windowAgreement.evaluated++;
        if (matching === evaluable && contradicting === 0 && evaluable >= 3) patterns[id].windowAgreement.full++;
      }
    }
  }
  let headline: SequentialContext['headline'] = null;
  let best = -1;
  for (const id of PATTERN_IDS) {
    const w = patterns[id].windows[cfg.primaryWindow];
    patterns[id].transition = `${w?.previousState ?? '—'} → ${w?.state ?? '—'}`;
    if (!w || STATE_RANK[w.state] === 0) continue;
    const score = STATE_RANK[w.state] * 100 + patterns[id].windowAgreement.full * 10 + (w.persistence ?? 0);
    if (score > best) {
      best = score;
      headline = { id, name: PATTERN_NAMES[id].name, short: PATTERN_NAMES[id].short, state: w.state };
    }
  }
  const active = (id: PatternId) => ACTIVE.includes(patterns[id].windows[cfg.primaryWindow]?.state ?? 'NONE');
  const context: ContextState = (active('C') || active('E')) && (active('D') || active('F'))
    ? 'CONFLICTING'
    : (headline?.state ?? 'NONE');
  return { vector, features, patterns, headline, context };
}

/* ─────────────────────────── series & tracker ─────────────────────────── */

export interface MarketContextOptions {
  lastIsLive?: boolean;
  liveClose?: number | null;
}

function isExpansionBar(bar: MarketContextBar, atr: number | null, cfg: MarketContextConfig): boolean {
  if (atr == null) return false;
  const body = Math.abs(bar.close - bar.open);
  return body > 0 && body >= cfg.expansionBodyAtr * atr && body >= minMove(atr, cfg);
}

function fingerprint(bar: MarketContextBar): string {
  const lv = bar.levels as unknown as { size?: number; length?: number };
  const n = bar.levels instanceof Map ? bar.levels.size : (lv?.length ?? -1);
  let buy = bar.totalBuy;
  let sell = bar.totalSell;
  if (!finite(buy) || !finite(sell)) {
    buy = 0;
    sell = 0;
    const list = bar.levels instanceof Map ? [...bar.levels.values()] : [...(bar.levels as Iterable<DisagreementLevelInput>)];
    for (const l of list) {
      buy += Number(l?.buy) || 0;
      sell += Number(l?.sell) || 0;
    }
  }
  return `${bar.open}|${bar.high}|${bar.low}|${bar.close}|${buy}|${sell}|${n}`;
}

interface Carry {
  /** Last completed row before the one being built. */
  prevRow: MarketContextRow | null;
  prevBar: MarketContextBar | null;
  /** Latest completed expansion candle strictly before the one being built. */
  expansion: RefSource | null;
  /** |Δ| of earlier completed candles, oldest first (bounded by effortLookback). */
  absDeltas: number[];
}

function buildRow(
  bar: MarketContextBar,
  index: number,
  bars: MarketContextBar[],
  provisional: boolean,
  carry: Carry,
  cfg: MarketContextConfig,
  dis: DisagreementCandle,
): MarketContextRow {
  const atr = priorAtr(bars, index, cfg.atrLookback, cfg.minAtrBars);
  const prevRow = carry.prevRow;
  const delta = dis.candleDelta;
  const baseline = carry.absDeltas.slice(-cfg.effortLookback);
  const enough = baseline.length >= cfg.effortMinHistory;
  const spatial = spatialConcentration(dis, atr, prevRow?.spatial ?? null, cfg);
  const struct = structure(bar, carry.prevBar, atr);

  let previous: TerritoryRef | null = null;
  const pb = carry.prevBar;
  if (pb && Math.abs(pb.close - pb.open) >= Math.max(minMove(atr, cfg), Number.MIN_VALUE)) {
    previous = territoryRef('PREVIOUS', { time: pb.time, open: pb.open, close: pb.close }, bar.close, delta, null, baseline, enough, cfg);
  }
  let expansion: TerritoryRef | null = null;
  if (carry.expansion) {
    expansion = territoryRef('EXPANSION', carry.expansion, bar.close, delta, prevRow?.territory.expansion ?? null, baseline, enough, cfg);
  }

  return {
    time: bar.time,
    index,
    provisional,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    atr,
    delta,
    totalVolume: dis.totalVolume,
    normalizedEffort: dis.totalVolume > 0 ? delta / dis.totalVolume : null,
    effortPct: enough ? percentileOf(Math.abs(delta), baseline) : null,
    effortScale: enough ? median(baseline) : null,
    isExpansion: !provisional && isExpansionBar(bar, atr, cfg),
    buyDisagreementRatio: dis.buyDisagreementRatio,
    sellDisagreementRatio: dis.sellDisagreementRatio,
    disagreementBalance: dis.disagreementBalance,
    totalDisagreementRatio: dis.totalDisagreementRatio,
    spatial,
    territory: { previous, expansion },
    structure: struct,
    sequence: null,
  };
}

function advance(carry: Carry, bar: MarketContextBar, row: MarketContextRow, cfg: MarketContextConfig): void {
  carry.prevRow = row;
  carry.prevBar = bar;
  if (row.isExpansion) carry.expansion = { time: bar.time, open: bar.open, close: bar.close };
  carry.absDeltas.push(Math.abs(row.delta));
  if (carry.absDeltas.length > cfg.effortLookback) carry.absDeltas.shift();
}

function withLive(bar: MarketContextBar, liveClose: number | null | undefined): MarketContextBar {
  if (!finite(liveClose)) return bar;
  return { ...bar, close: liveClose, high: Math.max(bar.high, liveClose), low: Math.min(bar.low, liveClose) };
}

/** Stateless full analysis. */
export function analyzeMarketContext(
  bars: MarketContextBar[],
  options: MarketContextOptions & { config?: Partial<MarketContextConfig> } = {},
): MarketContextRow[] {
  return new MarketContextTracker(options.config).update(bars, options);
}

/**
 * Incremental analysis for a live chart.
 *
 * A completed candle is computed once, with only itself and earlier candles, and
 * then returned unchanged on every later update (no repaint). It is recomputed
 * only when its own inputs change (a data correction) or an earlier candle's
 * inputs were corrected; then every later completed candle is rebuilt in order.
 * Older history loaded before the frozen candles does not rewrite them. The
 * forming candle is recomputed on every update and has no sequence.
 */
export class MarketContextTracker {
  readonly config: MarketContextConfig;
  private disConfig: DisagreementConfig;
  private frozen = new Map<number, { key: string; row: MarketContextRow; carry: Carry }>();

  constructor(config: Partial<MarketContextConfig> = {}) {
    this.config = resolveMarketContextConfig(config);
    this.disConfig = resolveDisagreementConfig(this.config.disagreement);
  }

  update(bars: MarketContextBar[], options: MarketContextOptions = {}): MarketContextRow[] {
    const cfg = this.config;
    const lastLive = !!options.lastIsLive && bars.length > 0;
    const out: MarketContextRow[] = [];
    const completed: MarketContextRow[] = [];
    let carry: Carry = { prevRow: null, prevBar: null, expansion: null, absDeltas: [] };
    let dirty = false;
    const seen = new Set<number>();
    for (let index = 0; index < bars.length; index++) {
      const provisional = lastLive && index === bars.length - 1;
      const raw = bars[index]!;
      if (provisional) {
        const bar = withLive(raw, options.liveClose);
        const dis = analyzeDisagreementCandle(bar, { index, provisional: true, config: this.disConfig });
        out.push(buildRow(bar, index, bars, true, carry, cfg, dis));
        break;
      }
      seen.add(raw.time);
      const key = fingerprint(raw);
      const hit = this.frozen.get(raw.time);
      if (hit && !dirty && hit.key === key) {
        hit.row.index = index;
        out.push(hit.row);
        completed.push(hit.row);
        carry = cloneCarry(hit.carry);
        continue;
      }
      if (hit) dirty = true; // data correction: rebuild this and every later completed candle
      const dis = analyzeDisagreementCandle(raw, { index, provisional: false, config: this.disConfig });
      const row = buildRow(raw, index, bars, false, carry, cfg, dis);
      completed.push(row);
      row.sequence = sequentialContext(completed, completed.length - 1, completed[completed.length - 2]?.sequence ?? null, cfg);
      advance(carry, raw, row, cfg);
      this.frozen.set(raw.time, { key, row, carry: cloneCarry(carry) });
      out.push(row);
    }
    for (const t of this.frozen.keys()) if (!seen.has(t)) this.frozen.delete(t);
    return out;
  }
}

function cloneCarry(c: Carry): Carry {
  return { prevRow: c.prevRow, prevBar: c.prevBar, expansion: c.expansion, absDeltas: [...c.absDeltas] };
}

/* ─────────────────────────── chart summary ─────────────────────────── */

export interface ContextPanel {
  volumeMigration: Migration | null;
  /** Retention of the expansion reference, else the previous-candle reference. */
  territoryRetained: number | null;
  territoryMethod: ReferenceMethod | null;
  opposingEffort: EffortLevel | null;
  disagreement: 'BUY' | 'SELL' | 'BALANCED' | null;
  persistence: { matching: number; valid: number } | null;
  context: ContextState | null;
  pattern: string | null;
}

/** The compact Layer-3 panel for one row. */
export function contextPanel(row: MarketContextRow, config: Partial<MarketContextConfig> | MarketContextConfig = {}): ContextPanel {
  const cfg = resolveMarketContextConfig(config);
  const ref = row.territory.expansion ?? row.territory.previous;
  const db = row.disagreementBalance;
  const polarity = resolveDisagreementConfig(cfg.disagreement).polarityMinBalance;
  const head = row.sequence?.headline ?? null;
  const w = head ? row.sequence!.patterns[head.id].windows[cfg.primaryWindow] : null;
  return {
    volumeMigration: row.spatial.volumeMigrationDir,
    territoryRetained: ref?.retention ?? null,
    territoryMethod: ref?.method ?? null,
    opposingEffort: ref?.opposingLevel ?? null,
    disagreement: db == null ? null : Math.abs(db) < polarity ? 'BALANCED' : db > 0 ? 'SELL' : 'BUY',
    persistence: w ? { matching: w.matchingCandles, valid: w.validCandles } : null,
    context: row.provisional ? null : (row.sequence?.context ?? 'NONE'),
    pattern: head?.short ?? null,
  };
}
