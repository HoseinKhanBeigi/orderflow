/**
 * §9 Price-following validation for the agreement migration engine.
 *
 * Pure functions over `AgreementCandle[]` (completed candles only). Nothing
 * here reads data after the candle a signal is stamped on, except the
 * outcome itself: FutureResponse(t, h) = (Close(t+h) − Close(t)) / ATR(t−1).
 * `AgreementCandle.atr` is `priorAtr(bars, t)`: the mean true range of
 * candles strictly before t, i.e. ATR(t−1).
 *
 * The module computes numbers from data it is given. It has no built-in
 * probabilities and produces no result without data.
 */
import type { AgreementCandle } from './agreement-migration.js';

export const VALIDATION_HORIZONS = [1, 2, 3, 5] as const;

/** (Close(t+h) − Close(t)) / ATR(t−1); null when t+h is missing or ATR is unusable. */
export function futureResponse(rows: AgreementCandle[], t: number, h: number): number | null {
  const a = rows[t];
  const b = rows[t + h];
  if (!a || !b || a.provisional || b.provisional) return null;
  if (a.atr == null || !(a.atr > 0)) return null;
  if (!Number.isFinite(a.close) || !Number.isFinite(b.close)) return null;
  return (b.close - a.close) / a.atr;
}

/** +1 long-side reading, −1 short-side reading, 0 / null no reading. */
export type SignalFn = (rows: AgreementCandle[], t: number) => 1 | -1 | 0;

export interface SignalDef {
  id: string;
  label: string;
  fn: SignalFn;
  /** Signal whose result this one should be compared to (e.g. migration alone). */
  reference?: string;
}

const has = (c: AgreementCandle, label: string) => c.transitions.some((x) => x.meaningful && x.label === label);
const resolved = (c: AgreementCandle, r: string) => c.resolutions.some((x) => x.resolution === r);

function recentResolution(rows: AgreementCandle[], t: number, r: string, back: number): boolean {
  for (let k = Math.max(0, t - back + 1); k <= t; k++) if (resolved(rows[k]!, r)) return true;
  return false;
}

export function defaultSignals(disagreementLimit = 0.2, resolutionLookback = 3): SignalDef[] {
  return [
    { id: 'BA_UP', label: 'BA centre migrates up', fn: (r, t) => (r[t]!.migration.BA.kind === 'UP' ? 1 : 0) },
    { id: 'SA_DOWN', label: 'SA centre migrates down', fn: (r, t) => (r[t]!.migration.SA.kind === 'DOWN' ? -1 : 0) },
    { id: 'SD_TO_BA', label: 'SD → BA in the same zone', fn: (r, t) => (has(r[t]!, 'SD→BA') ? 1 : 0) },
    { id: 'BD_TO_SA', label: 'BD → SA in the same zone', fn: (r, t) => (has(r[t]!, 'BD→SA') ? -1 : 0) },
    { id: 'DELAYED_BA', label: 'Unresolved buying resolves as delayed BA', fn: (r, t) => (resolved(r[t]!, 'DELAYED_BA') ? 1 : 0) },
    { id: 'DELAYED_SA', label: 'Unresolved selling resolves as delayed SA', fn: (r, t) => (resolved(r[t]!, 'DELAYED_SA') ? -1 : 0) },
    {
      id: 'BA_UP_LOW_BD',
      label: `BA up and BD ratio ≤ ${disagreementLimit}`,
      reference: 'BA_UP',
      fn: (r, t) => (r[t]!.migration.BA.kind === 'UP' && (r[t]!.ratio.BD ?? 0) <= disagreementLimit ? 1 : 0),
    },
    {
      id: 'SA_DOWN_LOW_SD',
      label: `SA down and SD ratio ≤ ${disagreementLimit}`,
      reference: 'SA_DOWN',
      fn: (r, t) => (r[t]!.migration.SA.kind === 'DOWN' && (r[t]!.ratio.SD ?? 0) <= disagreementLimit ? -1 : 0),
    },
    {
      id: 'BA_UP_DELAYED_BA',
      label: `BA up and a delayed BA in the last ${resolutionLookback} candles`,
      reference: 'BA_UP',
      fn: (r, t) => (r[t]!.migration.BA.kind === 'UP' && recentResolution(r, t, 'DELAYED_BA', resolutionLookback) ? 1 : 0),
    },
    {
      id: 'SA_DOWN_DELAYED_SA',
      label: `SA down and a delayed SA in the last ${resolutionLookback} candles`,
      reference: 'SA_DOWN',
      fn: (r, t) => (r[t]!.migration.SA.kind === 'DOWN' && recentResolution(r, t, 'DELAYED_SA', resolutionLookback) ? -1 : 0),
    },
    {
      id: 'STATE_BULL',
      label: 'Market state BULLISH_EMERGING / CONTINUATION',
      fn: (r, t) => (['BULLISH_EMERGING', 'BULLISH_CONTINUATION'].includes(r[t]!.machine?.state ?? '') ? 1 : 0),
    },
    {
      id: 'STATE_BEAR',
      label: 'Market state BEARISH_EMERGING / CONTINUATION',
      fn: (r, t) => (['BEARISH_EMERGING', 'BEARISH_CONTINUATION'].includes(r[t]!.machine?.state ?? '') ? -1 : 0),
    },
  ];
}

/* ───────────────────────────── statistics ───────────────────────────── */

export interface OutcomeStats {
  /** Signal occurrences with a defined outcome. */
  n: number;
  /** Occurrences whose move was non-zero (hit rate denominator). */
  nDirectional: number;
  hits: number;
  hitRate: number | null;
  /** Direction-adjusted response d·FR, in ATR. */
  meanReturn: number | null;
  medianReturn: number | null;
  /** Occurrences at least h candles apart (greedy, chronological). Used for the intervals. */
  nEffective: number;
  hitRateCI: [number, number] | null;
  meanReturnCI: [number, number] | null;
}

/** Wilson score interval. */
export function wilson(p: number, n: number, z = 1.96): [number, number] | null {
  if (!(n > 0)) return null;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const m = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - m), Math.min(1, c + m)];
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Greedy count of events at least `h` candles apart: overlapping outcomes share price path. */
export function nonOverlapping(indices: number[], h: number): number {
  let n = 0;
  let next = -Infinity;
  for (const i of indices) {
    if (i >= next) {
      n++;
      next = i + h;
    }
  }
  return n;
}

export interface Event {
  t: number;
  dir: 1 | -1;
  fr: number;
}

export function outcomeStats(events: Event[], h: number): OutcomeStats {
  const adj = events.map((e) => e.dir * e.fr);
  const dirs = adj.filter((x) => x !== 0);
  const hits = dirs.filter((x) => x > 0).length;
  const n = events.length;
  const hitRate = dirs.length ? hits / dirs.length : null;
  const mean = n ? adj.reduce((a, b) => a + b, 0) / n : null;
  const nEff = nonOverlapping(events.map((e) => e.t), h);
  // Intervals use the non-overlapping count so overlapping windows are not counted as independent.
  const effDir = dirs.length ? Math.max(1, Math.round((nEff * dirs.length) / Math.max(1, n))) : 0;
  let meanCI: [number, number] | null = null;
  if (mean != null && n > 1 && nEff > 1) {
    const sd = Math.sqrt(adj.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1));
    const half = (1.96 * sd) / Math.sqrt(nEff);
    meanCI = [mean - half, mean + half];
  }
  return {
    n,
    nDirectional: dirs.length,
    hits,
    hitRate,
    meanReturn: mean,
    medianReturn: median(adj),
    nEffective: nEff,
    hitRateCI: hitRate == null ? null : wilson(hitRate, effDir),
    meanReturnCI: meanCI,
  };
}

/* ───────────────────────────── baselines ───────────────────────────── */

export interface Split {
  /** [start, end) indices. */
  inSample: [number, number];
  outOfSample: [number, number];
}

/** Chronological split; nothing shuffled. */
export function chronologicalSplit(length: number, inSampleFraction = 0.6): Split {
  const cut = Math.max(0, Math.min(length, Math.floor(length * inSampleFraction)));
  return { inSample: [0, cut], outOfSample: [cut, length] };
}

function eventsFor(rows: AgreementCandle[], range: [number, number], h: number, dirAt: (t: number) => 1 | -1 | 0): Event[] {
  const out: Event[] = [];
  for (let t = range[0]; t < range[1]; t++) {
    const d = dirAt(t);
    if (!d) continue;
    // Outcome must lie inside the same segment: no in-sample event reads out-of-sample closes.
    if (t + h >= range[1]) continue;
    const fr = futureResponse(rows, t, h);
    if (fr == null) continue;
    out.push({ t, dir: d, fr });
  }
  return out;
}

const sgn = (x: number | null | undefined): 1 | -1 | 0 => (x == null || !Number.isFinite(x) || x === 0 ? 0 : x > 0 ? 1 : -1);

export interface PriceBuckets {
  retCuts: [number, number];
  volCuts: [number, number];
  lookback: number;
}

function recentReturn(rows: AgreementCandle[], t: number, k: number): number | null {
  const a = rows[t - k];
  const b = rows[t];
  if (!a || !b || b.atr == null || !(b.atr > 0)) return null;
  return (b.close - a.close) / b.atr;
}
function volatility(rows: AgreementCandle[], t: number): number | null {
  const c = rows[t]!;
  return c.atr != null && c.close > 0 ? c.atr / c.close : null;
}
function terciles(xs: number[]): [number, number] {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return [0, 0];
  return [s[Math.floor(s.length / 3)]!, s[Math.floor((2 * s.length) / 3)]!];
}

/** Tercile cut points for recent return and volatility, fitted on the in-sample segment only. */
export function fitPriceBuckets(rows: AgreementCandle[], range: [number, number], lookback = 3): PriceBuckets {
  const rets: number[] = [];
  const vols: number[] = [];
  for (let t = range[0]; t < range[1]; t++) {
    const r = recentReturn(rows, t, lookback);
    const v = volatility(rows, t);
    if (r != null && v != null) {
      rets.push(r);
      vols.push(v);
    }
  }
  return { retCuts: terciles(rets), volCuts: terciles(vols), lookback };
}

export function priceBucket(rows: AgreementCandle[], t: number, b: PriceBuckets): number | null {
  const r = recentReturn(rows, t, b.lookback);
  const v = volatility(rows, t);
  if (r == null || v == null) return null;
  const ri = r <= b.retCuts[0] ? 0 : r <= b.retCuts[1] ? 1 : 2;
  const vi = v <= b.volCuts[0] ? 0 : v <= b.volCuts[1] ? 1 : 2;
  return ri * 3 + vi;
}

export interface Comparison {
  id: string;
  label: string;
  stats: OutcomeStats;
  /** Signal hit rate − baseline hit rate, in percentage points. */
  hitRateLift: number | null;
  meanReturnLift: number | null;
}

export interface SignalResult {
  id: string;
  label: string;
  horizon: number;
  segment: 'in-sample' | 'out-of-sample';
  signal: OutcomeStats;
  longCount: number;
  shortCount: number;
  baselines: Comparison[];
}

function compare(id: string, label: string, signal: OutcomeStats, base: OutcomeStats): Comparison {
  return {
    id,
    label,
    stats: base,
    hitRateLift: signal.hitRate != null && base.hitRate != null ? (signal.hitRate - base.hitRate) * 100 : null,
    meanReturnLift: signal.meanReturn != null && base.meanReturn != null ? signal.meanReturn - base.meanReturn : null,
  };
}

/**
 * Evaluate one signal on one segment at one horizon against the §9 baselines.
 * Every baseline is measured on the same segment, in the signal's direction:
 * a short signal is compared with "price goes down" under each baseline.
 */
export function evaluateSignal(
  rows: AgreementCandle[],
  signal: SignalDef,
  all: SignalDef[],
  range: [number, number],
  segment: SignalResult['segment'],
  h: number,
  buckets: PriceBuckets,
): SignalResult {
  const ev = eventsFor(rows, range, h, (t) => signal.fn(rows, t));
  const s = outcomeStats(ev, h);
  // A baseline event is the baseline condition seen in the same direction as the signal.
  const sides = new Set(ev.map((e) => e.dir));
  const side: 1 | -1 = sides.size === 1 && sides.has(-1) ? -1 : 1;
  const same = (cond: (t: number) => 1 | -1 | 0) => (t: number) => (cond(t) === side ? side : 0);

  const baselines: Comparison[] = [];
  baselines.push(compare('UNCONDITIONAL', 'Unconditional (every candle)', s, outcomeStats(eventsFor(rows, range, h, () => side), h)));
  baselines.push(
    compare('MOMENTUM', 'Price momentum (last candle close-to-close)', s, outcomeStats(eventsFor(rows, range, h, same((t) => (t > 0 ? sgn(rows[t]!.close - rows[t - 1]!.close) : 0))), h)),
  );
  baselines.push(compare('CANDLE_DELTA', 'Candle delta sign', s, outcomeStats(eventsFor(rows, range, h, same((t) => sgn(rows[t]!.candleDelta))), h)));
  baselines.push(compare('AGREEMENT_BALANCE', 'Agreement balance sign alone', s, outcomeStats(eventsFor(rows, range, h, same((t) => sgn(rows[t]!.agreementBalance))), h)));
  if (signal.reference) {
    const ref = all.find((x) => x.id === signal.reference);
    if (ref) baselines.push(compare(ref.id, `${ref.label} (migration alone)`, s, outcomeStats(eventsFor(rows, range, h, (t) => ref.fn(rows, t)), h)));
  }

  // Matched price-only: for each signal event, the outcome of every candle in the same
  // segment and the same recent-return × volatility bucket, read in the signal's direction.
  // Baseline = average over signal events of their bucket's hit rate and mean response.
  const pools = new Map<number, number[]>();
  for (const e of eventsFor(rows, range, h, () => side)) {
    const b = priceBucket(rows, e.t, buckets);
    if (b == null) continue;
    const list = pools.get(b) ?? [];
    list.push(side * e.fr);
    pools.set(b, list);
  }
  const hitRates: number[] = [];
  const means: number[] = [];
  for (const e of ev) {
    const b = priceBucket(rows, e.t, buckets);
    const pool = b == null ? undefined : pools.get(b);
    if (!pool?.length) continue;
    const dirs = pool.filter((x) => x !== 0);
    if (dirs.length) hitRates.push(dirs.filter((x) => x > 0).length / dirs.length);
    means.push(pool.reduce((x, y) => x + y, 0) / pool.length);
  }
  if (means.length) {
    const avg = (xs: number[]) => (xs.length ? xs.reduce((x, y) => x + y, 0) / xs.length : null);
    const st: OutcomeStats = {
      n: means.length,
      nDirectional: hitRates.length,
      hits: 0,
      hitRate: avg(hitRates),
      meanReturn: avg(means),
      medianReturn: median(means),
      nEffective: s.nEffective,
      hitRateCI: null,
      meanReturnCI: null,
    };
    baselines.push(compare('MATCHED_PRICE', 'Matched price-only (recent return × volatility terciles)', s, st));
  }

  return {
    id: signal.id,
    label: signal.label,
    horizon: h,
    segment,
    signal: s,
    longCount: ev.filter((e) => e.dir === 1).length,
    shortCount: ev.filter((e) => e.dir === -1).length,
    baselines,
  };
}

export interface ValidationReport {
  candles: number;
  usable: number;
  split: Split;
  horizons: number[];
  results: SignalResult[];
}

/** Run every signal × horizon on both segments. `rows` must be completed candles only. */
export function validateAgreement(
  rows: AgreementCandle[],
  options: { signals?: SignalDef[]; horizons?: readonly number[]; inSampleFraction?: number; bucketLookback?: number } = {},
): ValidationReport {
  const completed = rows.filter((r) => !r.provisional);
  const signals = options.signals ?? defaultSignals();
  const horizons = [...(options.horizons ?? VALIDATION_HORIZONS)];
  const split = chronologicalSplit(completed.length, options.inSampleFraction ?? 0.6);
  const buckets = fitPriceBuckets(completed, split.inSample, options.bucketLookback ?? 3);
  const results: SignalResult[] = [];
  for (const s of signals) {
    for (const h of horizons) {
      results.push(evaluateSignal(completed, s, signals, split.inSample, 'in-sample', h, buckets));
      results.push(evaluateSignal(completed, s, signals, split.outOfSample, 'out-of-sample', h, buckets));
    }
  }
  return { candles: rows.length, usable: completed.filter((r) => r.atr != null).length, split, horizons, results };
}
