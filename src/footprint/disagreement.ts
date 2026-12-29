/**
 * Footprint effort–response disagreement.
 *
 * Compares where aggressive volume traded (effort) with where the candle closed
 * (response), on two independent scales:
 *
 *   Local   every footprint box: did the close finish beyond the box in the
 *           direction of that box's delta (agreement) or against it (disagreement)?
 *   Global  the whole candle: sign of Σ delta versus sign of Close − Open.
 *
 * Notation (per box i):
 *   A = ask volume (aggressive buys)    B = bid volume (aggressive sells)
 *   V = A + B    D = A − B    E = D / V
 *   L, H = actual lower / upper price boundary of the box, C = candle close
 *   Position: ABOVE if C > H, BELOW if C < L, INSIDE if L ≤ C ≤ H
 *   R = (C − H)/tick if ABOVE, (C − L)/tick if BELOW, 0 if INSIDE
 *
 * All of this is descriptive. Disagreement says executed aggressive volume and
 * the final close point opposite ways. It does not confirm absorption, trapped
 * traders, exhausted liquidity or future direction, and the strength score is
 * a weighting, not a probability.
 *
 * Deterministic and causal: a candle's numbers use only its own footprint, and
 * sequential stats use only that candle and earlier completed candles.
 */

import { tickSize as defaultTickSize } from './tick-size.js';

export type DisagreementPosition = 'ABOVE' | 'BELOW' | 'INSIDE';

export type DisagreementClass =
  | 'BUY_AGREEMENT'
  | 'BUY_DISAGREEMENT'
  | 'SELL_AGREEMENT'
  | 'SELL_DISAGREEMENT'
  | 'UNRESOLVED'
  | 'BALANCED';

export type GlobalDisagreementClass =
  | 'GLOBAL_BUY_DISAGREEMENT'
  | 'GLOBAL_SELL_DISAGREEMENT'
  | 'GLOBAL_AGREEMENT'
  | 'NEUTRAL';

export type DisagreementSide = 'BUY' | 'SELL';
export type DisagreementTrend = 'INCREASING' | 'DECREASING' | 'FLAT';

export interface DisagreementLevelInput {
  /** Box centre (the footprint level key). */
  price: number;
  /** Ask volume: aggressive buys. */
  buy: number;
  /** Bid volume: aggressive sells. */
  sell: number;
  /** Explicit box boundaries. Derived from price ± boxSize/2 when omitted. */
  low?: number;
  high?: number;
}

export interface DisagreementCandleInput {
  time?: number;
  open: number;
  high?: number;
  low?: number;
  close: number;
}

export interface DisagreementBarInput extends DisagreementCandleInput {
  time: number;
  levels: Iterable<DisagreementLevelInput> | Map<string, DisagreementLevelInput>;
}

export interface DisagreementConfig {
  /** Box height in price. null → footprint row size `tickSize(level.price)`. */
  boxSize: number | null;
  /** Unit of R(i). null → that box's own height. */
  tickSize: number | null;
  /** Significance: minimum V(i), in the volume's own units (quote USD here). */
  minVolume: number;
  /** Significance: minimum V(i) / TotalCandleVolume. */
  minVolumeShare: number;
  /** Significance: minimum |E(i)|. */
  minImbalance: number;
  /** Significance: minimum |R(i)| in ticks. */
  minResponseTicks: number;
  /** DistanceWeight = min(|R| / distanceScale, 1). Ticks, strictly positive. */
  distanceScale: number;
  /** A significant disagreement box is marked only from this Strength(i). */
  minStrength: number;
  /** Strength(i) drawn at full marker intensity. Strictly positive. */
  strengthFullScale: number;
  /** Sequential windows, in completed candles. */
  windows: number[];
  /** |slope| of a ratio per candle below which a window trend is FLAT. */
  trendEpsilon: number;
  /** A candle counts toward a persistence streak from this ratio. */
  persistenceMinRatio: number;
  /** |DisagreementBalance| below this gives polarity NONE. */
  polarityMinBalance: number;
  /** Width of a price zone for repeated-zone matching, in ticks (1 = identical box). */
  zoneTicks: number;
}

export const DISAGREEMENT_DEFAULTS: DisagreementConfig = {
  boxSize: null,
  tickSize: null,
  minVolume: 0,
  minVolumeShare: 0.03,
  minImbalance: 0.25,
  minResponseTicks: 2,
  distanceScale: 8,
  minStrength: 0.004,
  strengthFullScale: 0.05,
  windows: [3, 5, 10],
  trendEpsilon: 0.02,
  persistenceMinRatio: 0.15,
  polarityMinBalance: 0.1,
  zoneTicks: 1,
};

/** Threshold presets for the chart. RAW marks every disagreement box. */
export const DISAGREEMENT_PRESETS: Record<'STRICT' | 'NORMAL' | 'LOOSE' | 'RAW', Partial<DisagreementConfig>> = {
  STRICT: { minVolumeShare: 0.05, minImbalance: 0.4, minResponseTicks: 3, minStrength: 0.01 },
  NORMAL: {},
  LOOSE: { minVolumeShare: 0.01, minImbalance: 0.1, minResponseTicks: 1, minStrength: 0.001 },
  RAW: { minVolume: 0, minVolumeShare: 0, minImbalance: 0, minResponseTicks: 0, minStrength: 0 },
};

export interface DisagreementBox {
  price: number;
  low: number;
  high: number;
  /** Ask volume A(i). */
  ask: number;
  /** Bid volume B(i). */
  bid: number;
  volume: number;
  delta: number;
  /** Normalized effort E(i) = D / V, in [−1, 1]. */
  effort: number;
  position: DisagreementPosition;
  /** Signed response distance R(i), ticks. */
  responseTicks: number;
  tick: number;
  /** Raw classification, before any threshold. */
  classification: DisagreementClass;
  imbalanceStrength: number;
  volumeWeight: number;
  responseDistance: number;
  distanceWeight: number;
  strength: number;
  /** Which thresholds this box passed. */
  passes: { volume: boolean; volumeShare: boolean; imbalance: boolean; response: boolean };
  /** Passed every threshold. */
  significant: boolean;
  /** Significant disagreement with Strength ≥ minStrength: draw a BD / SD marker. */
  marker: 'BD' | 'SD' | null;
  /** Marker intensity in [0, 1] = min(Strength / strengthFullScale, 1). */
  intensity: number;
}

export interface DisagreementCandle {
  time: number;
  index: number;
  /** Still forming. Its numbers can change until the candle closes. */
  provisional: boolean;
  open: number;
  close: number;
  /** Tick used for this candle's centroid migration. */
  tick: number;
  boxes: DisagreementBox[];
  skippedBoxes: number;
  totalVolume: number;
  candleDelta: number;
  priceResponse: number;
  buyDisagreement: number;
  sellDisagreement: number;
  buyAgreement: number;
  sellAgreement: number;
  unresolvedEffort: number;
  totalDirectionalEffort: number;
  /** null when TotalDirectionalEffort is 0. */
  buyDisagreementRatio: number | null;
  sellDisagreementRatio: number | null;
  /** Sell ratio − buy ratio. Positive: more selling disagreement. null when undefined. */
  disagreementBalance: number | null;
  totalDisagreementRatio: number | null;
  /** Σ Strength(i) over BUY_DISAGREEMENT / SELL_DISAGREEMENT boxes. */
  buyStrength: number;
  sellStrength: number;
  maxBuyStrength: number;
  maxSellStrength: number;
  counts: Record<DisagreementClass, number>;
  significantBuyDisagreements: number;
  significantSellDisagreements: number;
  /** |D|-weighted price centre of BUY_ / SELL_DISAGREEMENT boxes. */
  buyCentroid: number | null;
  sellCentroid: number | null;
  global: GlobalDisagreementClass;
  /** Side of the agreement or disagreement effort; null for NEUTRAL. */
  globalSide: DisagreementSide | null;
  /** Completed candles only; null for a provisional candle. */
  sequence: DisagreementSequence | null;
}

export interface RepeatedZone {
  side: DisagreementSide;
  low: number;
  high: number;
  /** Distinct candles in the window with a significant disagreement here. */
  count: number;
  /** Candle times, oldest first. */
  times: number[];
}

export interface DisagreementWindowStats {
  size: number;
  fromTime: number;
  toTime: number;
  /** Least-squares slope of the ratio per candle. null with < 2 defined ratios. */
  buySlope: number | null;
  sellSlope: number | null;
  balanceSlope: number | null;
  buyTrend: DisagreementTrend | null;
  sellTrend: DisagreementTrend | null;
  /** Last defined balance − first defined balance in the window. */
  balanceChange: number | null;
  /** BUY ↔ SELL polarity flips inside the window (NONE candles are skipped). */
  polarityTransitions: number;
  /** Slope of the disagreement centroid, ticks per candle. + = moving up. */
  buyMigrationTicks: number | null;
  sellMigrationTicks: number | null;
  repeatedZones: RepeatedZone[];
}

export interface DisagreementSequence {
  polarity: DisagreementSide | 'NONE';
  /** Last non-NONE polarity before this candle. */
  previousPolarity: DisagreementSide | 'NONE';
  /** Polarity is BUY/SELL and differs from previousPolarity (BUY/SELL). */
  polarityTransition: boolean;
  /** Consecutive completed candles, ending here, with ratio ≥ persistenceMinRatio. */
  buyStreak: number;
  sellStreak: number;
  anyStreak: number;
  /** Keyed by window size; null until that many completed candles exist. */
  windows: Record<number, DisagreementWindowStats | null>;
}

const EMPTY_COUNTS = (): Record<DisagreementClass, number> => ({
  BUY_AGREEMENT: 0,
  BUY_DISAGREEMENT: 0,
  SELL_AGREEMENT: 0,
  SELL_DISAGREEMENT: 0,
  UNRESOLVED: 0,
  BALANCED: 0,
});

function finite(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

/** Kill float noise like 0.30000000000000004 so boundary tests stay exact. */
function clean(n: number): number {
  return Number(n.toFixed(10));
}

function positive(n: unknown): n is number {
  return finite(n) && n > 0;
}

export function resolveDisagreementConfig(config: Partial<DisagreementConfig> = {}): DisagreementConfig {
  const out: DisagreementConfig = { ...DISAGREEMENT_DEFAULTS };
  for (const [k, v] of Object.entries(config)) {
    if (v !== undefined) (out as unknown as Record<string, unknown>)[k] = v;
  }
  if (!positive(out.distanceScale)) throw new RangeError('distanceScale must be a strictly positive number');
  if (!positive(out.strengthFullScale)) throw new RangeError('strengthFullScale must be a strictly positive number');
  if (out.boxSize != null && !positive(out.boxSize)) throw new RangeError('boxSize must be positive or null');
  if (out.tickSize != null && !positive(out.tickSize)) throw new RangeError('tickSize must be positive or null');
  if (!positive(out.zoneTicks)) throw new RangeError('zoneTicks must be a strictly positive number');
  for (const key of ['minVolume', 'minVolumeShare', 'minImbalance', 'minResponseTicks', 'minStrength', 'trendEpsilon', 'persistenceMinRatio', 'polarityMinBalance'] as const) {
    if (!finite(out[key]) || out[key] < 0) throw new RangeError(`${key} must be a finite number ≥ 0`);
  }
  const windows = [...new Set((out.windows ?? []).map((w) => Math.round(w)))].filter((w) => w >= 2).sort((a, b) => a - b);
  out.windows = windows;
  return out;
}

function levelList(levels: DisagreementBarInput['levels'] | undefined | null): DisagreementLevelInput[] {
  if (!levels) return [];
  if (levels instanceof Map) return [...levels.values()];
  return [...levels];
}

export function closePosition(close: number, low: number, high: number): DisagreementPosition {
  if (close > high) return 'ABOVE';
  if (close < low) return 'BELOW';
  return 'INSIDE';
}

export function responseTicks(close: number, low: number, high: number, tick: number): number {
  const pos = closePosition(close, low, high);
  if (pos === 'ABOVE') return clean((close - high) / tick);
  if (pos === 'BELOW') return clean((close - low) / tick);
  return 0;
}

/** BALANCED wins whenever D is exactly 0; otherwise INSIDE is UNRESOLVED. */
export function classifyBox(delta: number, position: DisagreementPosition): DisagreementClass {
  if (delta === 0) return 'BALANCED';
  if (position === 'INSIDE') return 'UNRESOLVED';
  if (delta > 0) return position === 'ABOVE' ? 'BUY_AGREEMENT' : 'BUY_DISAGREEMENT';
  return position === 'BELOW' ? 'SELL_AGREEMENT' : 'SELL_DISAGREEMENT';
}

/**
 * Classify every valid box of one candle. Empty boxes (V ≤ 0) and invalid ones
 * (non-finite or negative volume, bad price, low > high) are skipped and counted.
 */
export function classifyDisagreementBoxes(
  levels: DisagreementBarInput['levels'],
  candle: DisagreementCandleInput,
  config: Partial<DisagreementConfig> | DisagreementConfig = {},
): { boxes: DisagreementBox[]; skipped: number; totalVolume: number } {
  const cfg = resolveDisagreementConfig(config);
  const close = candle.close;
  const raw = levelList(levels);
  if (!finite(close)) return { boxes: [], skipped: raw.length, totalVolume: 0 };

  type Prepared = { lv: DisagreementLevelInput; low: number; high: number; tick: number; a: number; b: number; v: number };
  const prepared: Prepared[] = [];
  let skipped = 0;
  let totalVolume = 0;
  for (const lv of raw) {
    const a = lv?.buy;
    const b = lv?.sell;
    const price = lv?.price;
    if (!finite(a) || !finite(b) || a < 0 || b < 0 || !finite(price)) {
      skipped++;
      continue;
    }
    const v = a + b;
    if (!(v > 0)) {
      skipped++;
      continue;
    }
    const size = cfg.boxSize ?? defaultTickSize(Math.abs(price));
    const low = finite(lv.low) ? lv.low : clean(price - size / 2);
    const high = finite(lv.high) ? lv.high : clean(price + size / 2);
    if (!(low <= high)) {
      skipped++;
      continue;
    }
    const tick = cfg.tickSize ?? (high > low ? clean(high - low) : defaultTickSize(Math.abs(price)));
    prepared.push({ lv, low, high, tick, a, b, v });
    totalVolume += v;
  }

  const boxes: DisagreementBox[] = prepared
    .sort((x, y) => y.lv.price - x.lv.price)
    .map(({ lv, low, high, tick, a, b, v }) => {
      const delta = a - b;
      const effort = delta / v;
      const position = closePosition(close, low, high);
      const r = responseTicks(close, low, high, tick);
      const classification = classifyBox(delta, position);
      const imbalanceStrength = Math.abs(effort);
      const volumeWeight = totalVolume > 0 ? v / totalVolume : 0;
      const responseDistance = Math.abs(r);
      const distanceWeight = Math.min(responseDistance / cfg.distanceScale, 1);
      const strength = imbalanceStrength * volumeWeight * distanceWeight;
      const passes = {
        volume: v >= cfg.minVolume,
        volumeShare: volumeWeight >= cfg.minVolumeShare,
        imbalance: imbalanceStrength >= cfg.minImbalance,
        response: responseDistance >= cfg.minResponseTicks,
      };
      const significant = passes.volume && passes.volumeShare && passes.imbalance && passes.response;
      const isDis = classification === 'BUY_DISAGREEMENT' || classification === 'SELL_DISAGREEMENT';
      const marker = significant && isDis && strength >= cfg.minStrength
        ? (classification === 'BUY_DISAGREEMENT' ? 'BD' : 'SD')
        : null;
      return {
        price: lv.price,
        low,
        high,
        ask: a,
        bid: b,
        volume: v,
        delta,
        effort,
        position,
        responseTicks: r,
        tick,
        classification,
        imbalanceStrength,
        volumeWeight,
        responseDistance,
        distanceWeight,
        strength,
        passes,
        significant,
        marker,
        intensity: Math.min(strength / cfg.strengthFullScale, 1),
      };
    });

  return { boxes, skipped, totalVolume };
}

export function globalDisagreement(candleDelta: number, priceResponse: number): { global: GlobalDisagreementClass; side: DisagreementSide | null } {
  if (!finite(candleDelta) || !finite(priceResponse)) return { global: 'NEUTRAL', side: null };
  if (candleDelta > 0 && priceResponse < 0) return { global: 'GLOBAL_BUY_DISAGREEMENT', side: 'BUY' };
  if (candleDelta < 0 && priceResponse > 0) return { global: 'GLOBAL_SELL_DISAGREEMENT', side: 'SELL' };
  if (candleDelta > 0 && priceResponse > 0) return { global: 'GLOBAL_AGREEMENT', side: 'BUY' };
  if (candleDelta < 0 && priceResponse < 0) return { global: 'GLOBAL_AGREEMENT', side: 'SELL' };
  return { global: 'NEUTRAL', side: null };
}

function ratio(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null;
}

/** Local + global disagreement for one candle. `sequence` is filled by the series functions. */
export function analyzeDisagreementCandle(
  bar: DisagreementBarInput,
  options: { index?: number; provisional?: boolean; config?: Partial<DisagreementConfig> | DisagreementConfig } = {},
): DisagreementCandle {
  const cfg = resolveDisagreementConfig(options.config);
  const { boxes, skipped, totalVolume } = classifyDisagreementBoxes(bar.levels, bar, cfg);
  const counts = EMPTY_COUNTS();
  let candleDelta = 0;
  let buyDis = 0;
  let sellDis = 0;
  let buyAgr = 0;
  let sellAgr = 0;
  let unresolved = 0;
  let totalDirectional = 0;
  let buyStrength = 0;
  let sellStrength = 0;
  let maxBuyStrength = 0;
  let maxSellStrength = 0;
  let sigBuy = 0;
  let sigSell = 0;
  let buyPx = 0;
  let sellPx = 0;
  for (const box of boxes) {
    const abs = Math.abs(box.delta);
    counts[box.classification]++;
    candleDelta += box.delta;
    totalDirectional += abs;
    switch (box.classification) {
      case 'BUY_DISAGREEMENT':
        buyDis += abs;
        buyPx += abs * box.price;
        buyStrength += box.strength;
        maxBuyStrength = Math.max(maxBuyStrength, box.strength);
        if (box.significant) sigBuy++;
        break;
      case 'SELL_DISAGREEMENT':
        sellDis += abs;
        sellPx += abs * box.price;
        sellStrength += box.strength;
        maxSellStrength = Math.max(maxSellStrength, box.strength);
        if (box.significant) sigSell++;
        break;
      case 'BUY_AGREEMENT':
        buyAgr += abs;
        break;
      case 'SELL_AGREEMENT':
        sellAgr += abs;
        break;
      case 'UNRESOLVED':
        unresolved += abs;
        break;
      default:
        break;
    }
  }
  const buyRatio = ratio(buyDis, totalDirectional);
  const sellRatio = ratio(sellDis, totalDirectional);
  const priceResponse = finite(bar.close) && finite(bar.open) ? bar.close - bar.open : NaN;
  const g = globalDisagreement(candleDelta, priceResponse);
  const refPx = finite(bar.close) ? Math.abs(bar.close) : 0;
  return {
    time: bar.time,
    index: options.index ?? 0,
    provisional: !!options.provisional,
    open: bar.open,
    close: bar.close,
    tick: cfg.tickSize ?? defaultTickSize(refPx),
    boxes,
    skippedBoxes: skipped,
    totalVolume,
    candleDelta,
    priceResponse,
    buyDisagreement: buyDis,
    sellDisagreement: sellDis,
    buyAgreement: buyAgr,
    sellAgreement: sellAgr,
    unresolvedEffort: unresolved,
    totalDirectionalEffort: totalDirectional,
    buyDisagreementRatio: buyRatio,
    sellDisagreementRatio: sellRatio,
    disagreementBalance: buyRatio == null || sellRatio == null ? null : sellRatio - buyRatio,
    totalDisagreementRatio: buyRatio == null || sellRatio == null ? null : buyRatio + sellRatio,
    buyStrength,
    sellStrength,
    maxBuyStrength,
    maxSellStrength,
    counts,
    significantBuyDisagreements: sigBuy,
    significantSellDisagreements: sigSell,
    buyCentroid: buyDis > 0 ? buyPx / buyDis : null,
    sellCentroid: sellDis > 0 ? sellPx / sellDis : null,
    global: g.global,
    globalSide: g.side,
    sequence: null,
  };
}

/* ─────────────────────────── sequential analysis ─────────────────────────── */

/** Least-squares slope of y against its position; null entries are skipped, order kept. */
function slope(values: Array<number | null>): number | null {
  let n = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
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

function trendOf(s: number | null, eps: number): DisagreementTrend | null {
  if (s == null) return null;
  if (s > eps) return 'INCREASING';
  if (s < -eps) return 'DECREASING';
  return 'FLAT';
}

function polarityOf(c: DisagreementCandle, cfg: DisagreementConfig): DisagreementSide | 'NONE' {
  const db = c.disagreementBalance;
  if (db == null || Math.abs(db) < cfg.polarityMinBalance) return 'NONE';
  return db > 0 ? 'SELL' : 'BUY';
}

function repeatedZones(rows: DisagreementCandle[], cfg: DisagreementConfig): RepeatedZone[] {
  const zones = new Map<string, { side: DisagreementSide; low: number; high: number; times: number[] }>();
  for (const row of rows) {
    const seen = new Set<string>();
    for (const box of row.boxes) {
      if (!box.significant) continue;
      const side: DisagreementSide | null = box.classification === 'BUY_DISAGREEMENT'
        ? 'BUY'
        : box.classification === 'SELL_DISAGREEMENT' ? 'SELL' : null;
      if (!side) continue;
      const width = box.tick * cfg.zoneTicks;
      // Zones are centred on box prices, so zoneTicks = 1 is exactly the box itself.
      const zone = Math.round(clean(box.price / width));
      const key = `${side}|${zone}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let z = zones.get(key);
      if (!z) {
        z = { side, low: clean((zone - 0.5) * width), high: clean((zone + 0.5) * width), times: [] };
        zones.set(key, z);
      }
      z.times.push(row.time);
    }
  }
  return [...zones.values()]
    .filter((z) => z.times.length >= 2)
    .map((z) => ({ side: z.side, low: z.low, high: z.high, count: z.times.length, times: z.times }))
    .sort((a, b) => b.count - a.count || b.high - a.high);
}

function windowStats(rows: DisagreementCandle[], polarities: Array<DisagreementSide | 'NONE'>, cfg: DisagreementConfig): DisagreementWindowStats {
  const buy = rows.map((r) => r.buyDisagreementRatio);
  const sell = rows.map((r) => r.sellDisagreementRatio);
  const bal = rows.map((r) => r.disagreementBalance);
  const tick = rows[rows.length - 1]!.tick || 1;
  const buyC = rows.map((r) => (r.buyCentroid == null ? null : r.buyCentroid / tick));
  const sellC = rows.map((r) => (r.sellCentroid == null ? null : r.sellCentroid / tick));
  const definedBal = bal.filter((v): v is number => v != null);
  let transitions = 0;
  let last: DisagreementSide | null = null;
  for (const p of polarities) {
    if (p === 'NONE') continue;
    if (last && p !== last) transitions++;
    last = p;
  }
  const buySlope = slope(buy);
  const sellSlope = slope(sell);
  return {
    size: rows.length,
    fromTime: rows[0]!.time,
    toTime: rows[rows.length - 1]!.time,
    buySlope,
    sellSlope,
    balanceSlope: slope(bal),
    buyTrend: trendOf(buySlope, cfg.trendEpsilon),
    sellTrend: trendOf(sellSlope, cfg.trendEpsilon),
    balanceChange: definedBal.length >= 2 ? definedBal[definedBal.length - 1]! - definedBal[0]! : null,
    polarityTransitions: transitions,
    buyMigrationTicks: slope(buyC),
    sellMigrationTicks: slope(sellC),
    repeatedZones: repeatedZones(rows, cfg),
  };
}

/**
 * Fill `sequence` for every completed candle, using that candle and earlier
 * completed candles only. Provisional candles keep `sequence: null`.
 */
export function attachDisagreementSequences(
  candles: DisagreementCandle[],
  config: Partial<DisagreementConfig> | DisagreementConfig = {},
  reuse?: (index: number, candle: DisagreementCandle) => DisagreementSequence | null | undefined,
): DisagreementCandle[] {
  const cfg = resolveDisagreementConfig(config);
  const completed = candles.filter((c) => !c.provisional);
  const polarities = completed.map((c) => polarityOf(c, cfg));
  let buyStreak = 0;
  let sellStreak = 0;
  let anyStreak = 0;
  let prevPolarity: DisagreementSide | 'NONE' = 'NONE';
  completed.forEach((c, i) => {
    const buyOn = (c.buyDisagreementRatio ?? 0) >= cfg.persistenceMinRatio && c.buyDisagreement > 0;
    const sellOn = (c.sellDisagreementRatio ?? 0) >= cfg.persistenceMinRatio && c.sellDisagreement > 0;
    buyStreak = buyOn ? buyStreak + 1 : 0;
    sellStreak = sellOn ? sellStreak + 1 : 0;
    anyStreak = buyOn || sellOn ? anyStreak + 1 : 0;
    const polarity = polarities[i]!;
    const cached = reuse?.(i, c);
    if (cached) {
      c.sequence = { ...cached, buyStreak, sellStreak, anyStreak, previousPolarity: prevPolarity, polarity, polarityTransition: polarity !== 'NONE' && prevPolarity !== 'NONE' && polarity !== prevPolarity };
    } else {
      const windows: Record<number, DisagreementWindowStats | null> = {};
      for (const n of cfg.windows) {
        windows[n] = i + 1 >= n ? windowStats(completed.slice(i + 1 - n, i + 1), polarities.slice(i + 1 - n, i + 1), cfg) : null;
      }
      c.sequence = {
        polarity,
        previousPolarity: prevPolarity,
        polarityTransition: polarity !== 'NONE' && prevPolarity !== 'NONE' && polarity !== prevPolarity,
        buyStreak,
        sellStreak,
        anyStreak,
        windows,
      };
    }
    if (polarity !== 'NONE') prevPolarity = polarity;
  });
  for (const c of candles) if (c.provisional) c.sequence = null;
  return candles;
}

/* ───────────────────────────── position reading ───────────────────────────── */

export type DisagreementPositionSide = 'BUY' | 'SELL' | 'WAIT';

export interface DisagreementPositionConfig {
  /** |SD − BD| (shares of |Δ|) must reach this before a side is named. */
  minEdge: number;
  /** Unresolved share at or above this → WAIT (the effort sits at the close, undecided). */
  maxUnresolved: number;
}

export const DISAGREEMENT_POSITION_DEFAULTS: DisagreementPositionConfig = {
  minEdge: 0.15,
  maxUnresolved: 0.5,
};

export interface DisagreementPositionReading {
  side: DisagreementPositionSide;
  /** SD − BD as shares of |Δ|. + = sellers failed more (BUY lean). null without |Δ|. */
  edge: number | null;
  buyDisagreement: number | null;
  sellDisagreement: number | null;
  unresolved: number | null;
  /** Why the reading is what it is, in words. */
  reason: string;
}

/**
 * One candle's position reading from its local disagreement and unresolved effort.
 *
 *   Sell disagreement (sell-delta boxes the close finished above): sellers failed → BUY lean.
 *   Buy disagreement  (buy-delta boxes the close finished below): buyers failed → SELL lean.
 *   Unresolved (delta boxes the close finished inside): effort at the close, undecided.
 *
 *   UN ≥ maxUnresolved         → WAIT
 *   SD − BD ≥  minEdge         → BUY
 *   SD − BD ≤ −minEdge         → SELL
 *   otherwise                  → WAIT
 *
 * A deterministic reading of what the footprint shows, not a forecast or an order.
 */
export function disagreementPosition(
  candle: Pick<DisagreementCandle, 'buyDisagreementRatio' | 'sellDisagreementRatio' | 'unresolvedEffort' | 'totalDirectionalEffort'>,
  config: Partial<DisagreementPositionConfig> = {},
): DisagreementPositionReading {
  const cfg = { ...DISAGREEMENT_POSITION_DEFAULTS, ...config };
  const total = candle.totalDirectionalEffort;
  if (!(total > 0) || candle.buyDisagreementRatio == null || candle.sellDisagreementRatio == null) {
    return { side: 'WAIT', edge: null, buyDisagreement: null, sellDisagreement: null, unresolved: null, reason: 'no directional effort' };
  }
  const bd = candle.buyDisagreementRatio;
  const sd = candle.sellDisagreementRatio;
  const un = candle.unresolvedEffort / total;
  const edge = sd - bd;
  const base = { edge, buyDisagreement: bd, sellDisagreement: sd, unresolved: un };
  if (un >= cfg.maxUnresolved) return { side: 'WAIT', ...base, reason: 'most effort is unresolved at the close' };
  if (edge >= cfg.minEdge) return { side: 'BUY', ...base, reason: 'sellers failed: sell disagreement outweighs buy disagreement' };
  if (edge <= -cfg.minEdge) return { side: 'SELL', ...base, reason: 'buyers failed: buy disagreement outweighs sell disagreement' };
  return { side: 'WAIT', ...base, reason: 'buy and sell disagreement too close' };
}

export interface DisagreementSeriesOptions {
  /** The last bar is still forming: mark it provisional and leave it out of sequences. */
  lastIsLive?: boolean;
  /** Close to use for the forming bar (e.g. the live trade price). */
  liveClose?: number | null;
  config?: Partial<DisagreementConfig>;
}

function liveBar(bar: DisagreementBarInput, liveClose: number | null | undefined): DisagreementBarInput {
  return finite(liveClose) ? { ...bar, close: liveClose } : bar;
}

/** Stateless full analysis. Use DisagreementTracker on a chart that redraws often. */
export function analyzeDisagreementSeries(bars: DisagreementBarInput[], options: DisagreementSeriesOptions = {}): DisagreementCandle[] {
  const cfg = resolveDisagreementConfig(options.config);
  const lastLive = !!options.lastIsLive && bars.length > 0;
  const out = bars.map((bar, index) => {
    const provisional = lastLive && index === bars.length - 1;
    return analyzeDisagreementCandle(provisional ? liveBar(bar, options.liveClose) : bar, { index, provisional, config: cfg });
  });
  return attachDisagreementSequences(out, cfg);
}

type Fingerprinted = { open: number; high?: number; low?: number; close: number; totalBuy?: number; totalSell?: number; levels: unknown };

/** Cheap identity of a closed bar's inputs; changes only if the data itself was corrected. */
function fingerprint(bar: Fingerprinted): string {
  const lv = bar.levels as { size?: number; length?: number } | null;
  const n = lv instanceof Map ? lv.size : (lv?.length ?? -1);
  if (finite(bar.totalBuy) && finite(bar.totalSell)) {
    return `${bar.open}|${bar.high}|${bar.low}|${bar.close}|${bar.totalBuy}|${bar.totalSell}|${n}`;
  }
  let buy = 0;
  let sell = 0;
  for (const l of levelList(bar.levels as DisagreementBarInput['levels'])) {
    buy += Number(l?.buy) || 0;
    sell += Number(l?.sell) || 0;
  }
  return `${bar.open}|${bar.high}|${bar.low}|${bar.close}|${buy}|${sell}|${n}`;
}

/**
 * Incremental series analysis for a live chart.
 *
 * Completed candles are frozen: each is computed once and returned unchanged
 * on every later update. A completed candle is recomputed only if its own
 * inputs change (a data correction such as a backfill rewriting the candle),
 * never because a newer candle arrived. The forming candle is recomputed on
 * every update and flagged provisional.
 */
export class DisagreementTracker {
  readonly config: DisagreementConfig;
  private frozen = new Map<number, { key: string; rev: number; candle: DisagreementCandle; seqStamp: string | null; seq: DisagreementSequence | null }>();
  private rev = 0;

  constructor(config: Partial<DisagreementConfig> = {}) {
    this.config = resolveDisagreementConfig(config);
  }

  update(bars: Array<DisagreementBarInput & { totalBuy?: number; totalSell?: number }>, options: Omit<DisagreementSeriesOptions, 'config'> = {}): DisagreementCandle[] {
    const lastLive = !!options.lastIsLive && bars.length > 0;
    const seen = new Set<number>();
    const out: DisagreementCandle[] = bars.map((bar, index) => {
      const provisional = lastLive && index === bars.length - 1;
      if (provisional) {
        return analyzeDisagreementCandle(liveBar(bar, options.liveClose), { index, provisional: true, config: this.config });
      }
      seen.add(bar.time);
      const key = fingerprint(bar);
      const hit = this.frozen.get(bar.time);
      if (hit && hit.key === key) {
        hit.candle.index = index;
        return hit.candle;
      }
      const candle = analyzeDisagreementCandle(bar, { index, provisional: false, config: this.config });
      this.frozen.set(bar.time, { key, rev: ++this.rev, candle, seqStamp: null, seq: null });
      return candle;
    });
    for (const t of this.frozen.keys()) if (!seen.has(t)) this.frozen.delete(t);

    // Reuse a candle's sequence only while its longest window holds the same
    // first candle and no candle inside it was (re)computed since.
    const maxW = this.config.windows[this.config.windows.length - 1] ?? 1;
    const completed = out.filter((c) => !c.provisional);
    const revs = completed.map((c) => this.frozen.get(c.time)?.rev ?? 0);
    const stamps = completed.map((_, i) => {
      const from = Math.max(0, i + 1 - maxW);
      let maxRev = 0;
      for (let k = from; k <= i; k++) if (revs[k]! > maxRev) maxRev = revs[k]!;
      return `${completed[from]!.time}|${i + 1 - from}|${maxRev}`;
    });
    attachDisagreementSequences(out, this.config, (i, c) => {
      const f = this.frozen.get(c.time);
      return f && f.seq && f.seqStamp === stamps[i] ? f.seq : null;
    });
    completed.forEach((c, i) => {
      const f = this.frozen.get(c.time);
      if (f && c.sequence) {
        f.seqStamp = stamps[i]!;
        f.seq = c.sequence;
      }
    });
    return out;
  }
}
