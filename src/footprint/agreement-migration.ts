/**
 * Agreement migration and price following.
 *
 * Tracks how agreement, disagreement and unresolved footprint boxes evolve
 * across consecutive candles and price levels.
 *
 * Built on the effort–response disagreement module: box boundaries, A, B, V,
 * D, E and the close position come from `classifyDisagreementBoxes`; the
 * UNRESOLVED class is split here by the sign of D into UB / US. ATR is
 * `priorAtr` (mean true range of prior candles only). Pattern states reuse
 * `classifyContextState` from the market-context module.
 *
 *   §2 strength / ratio / balance per state      §3 spatial centre per state
 *   §4 centre migration + window statistics      §5 box-to-box transitions
 *   §6 unresolved memory and delayed resolution  §7 patterns A–G
 *   §8 deterministic market state machine
 *
 * Deterministic and causal. A completed candle's numbers use only that candle
 * and earlier ones; the forming candle is provisional and never enters
 * memory, patterns or the state machine. Descriptive research, not a signal.
 */

import { priorAtr } from './delta-progress.js';
import { tickSize as defaultTickSize } from './tick-size.js';
import {
  classifyDisagreementBoxes,
  resolveDisagreementConfig,
  type DisagreementBarInput,
  type DisagreementBox,
  type DisagreementConfig,
  type DisagreementLevelInput,
} from './disagreement.js';
import { classifyContextState, type ConditionStatus, type ContextState, type PatternCondition } from './market-context.js';

/* ─────────────────────────────── states ─────────────────────────────── */

export type BoxState = 'BA' | 'SA' | 'BD' | 'SD' | 'UB' | 'US' | 'BAL';
export const BOX_STATES: BoxState[] = ['BA', 'SA', 'BD', 'SD', 'UB', 'US', 'BAL'];
export type CenterState = Exclude<BoxState, 'BAL'>;
export const CENTER_STATES: CenterState[] = ['BA', 'SA', 'BD', 'SD', 'UB', 'US'];
export type MigratingState = 'BA' | 'SA' | 'BD' | 'SD';
export const MIGRATING_STATES: MigratingState[] = ['BA', 'SA', 'BD', 'SD'];

/**
 * BA: D>0, C>H   SA: D<0, C<L   BD: D>0, C<L   SD: D<0, C>H
 * UB: D>0, L≤C≤H US: D<0, L≤C≤H BAL: D=0
 */
export function boxState(delta: number, close: number, low: number, high: number): BoxState {
  if (delta === 0) return 'BAL';
  const inside = close >= low && close <= high;
  if (delta > 0) return inside ? 'UB' : close > high ? 'BA' : 'BD';
  return inside ? 'US' : close < low ? 'SA' : 'SD';
}

/* ─────────────────────────────── config ─────────────────────────────── */

export interface AgreementConfig {
  atrLookback: number;
  minAtrBars: number;
  /** A state is "present" in a candle when its ratio reaches this. */
  presenceMin: number;
  /** |migration| at or below this many ticks is STATIONARY. */
  stationaryTicks: number;
  /** Two boxes match across candles when overlap / shorter height reaches this. */
  overlapMin: number;
  /** Extra match tolerance in ticks when boxes do not overlap (0 = overlap only). */
  toleranceTicks: number;
  /** A transition is "meaningful" (chart) from this current-box |D| / TotalEffort. */
  transitionMinEffortShare: number;
  /** ...and this current-box volume, in the volume's own units. */
  transitionMinVolume: number;
  /** Pending unresolved boxes expire after this many completed candles. */
  unresolvedExpiry: number;
  windows: number[];
  primaryWindow: number;
  /** Slope threshold, ticks per candle, for centre migration. */
  slopeEpsTicks: number;
  /** Slope threshold per candle for ratios. */
  slopeEpsRatio: number;
  /** Slope threshold per candle for close / ATR. */
  slopeEpsAtr: number;
  /** Mean disagreement ratio at or below this is "limited". */
  disagreementLimit: number;
  /** Mean UB + US ratio at or above this is "significant unresolved". */
  unresolvedHigh: number;
  persistenceMin: number;
  /** Box thresholds passed to the disagreement module (box size, tick). */
  disagreement: Partial<DisagreementConfig>;
}

export const AGREEMENT_DEFAULTS: AgreementConfig = {
  atrLookback: 14,
  minAtrBars: 5,
  presenceMin: 0.05,
  stationaryTicks: 1,
  overlapMin: 0.5,
  toleranceTicks: 0,
  transitionMinEffortShare: 0.1,
  transitionMinVolume: 0,
  unresolvedExpiry: 10,
  windows: [3, 5, 10],
  primaryWindow: 5,
  slopeEpsTicks: 0.5,
  slopeEpsRatio: 0.02,
  slopeEpsAtr: 0.02,
  disagreementLimit: 0.2,
  unresolvedHigh: 0.4,
  persistenceMin: 0.6,
  disagreement: {},
};

function finite(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

function clean(n: number): number {
  return Number(n.toFixed(10));
}

export function resolveAgreementConfig(config: Partial<AgreementConfig> = {}): AgreementConfig {
  const out: AgreementConfig = { ...AGREEMENT_DEFAULTS };
  for (const [k, v] of Object.entries(config)) if (v !== undefined) (out as unknown as Record<string, unknown>)[k] = v;
  for (const key of ['presenceMin', 'stationaryTicks', 'overlapMin', 'toleranceTicks', 'transitionMinEffortShare', 'transitionMinVolume',
    'slopeEpsTicks', 'slopeEpsRatio', 'slopeEpsAtr', 'disagreementLimit', 'unresolvedHigh', 'persistenceMin'] as const) {
    if (!finite(out[key]) || out[key] < 0) throw new RangeError(`${key} must be a finite number ≥ 0`);
  }
  if (!(out.overlapMin <= 1)) throw new RangeError('overlapMin must be ≤ 1');
  for (const key of ['atrLookback', 'minAtrBars', 'unresolvedExpiry'] as const) {
    if (!finite(out[key]) || out[key] < 1) throw new RangeError(`${key} must be ≥ 1`);
  }
  out.windows = [...new Set((out.windows ?? []).map((w) => Math.round(w)))].filter((w) => w >= 2).sort((a, b) => a - b);
  if (!out.windows.includes(out.primaryWindow)) out.primaryWindow = out.windows[Math.floor(out.windows.length / 2)] ?? 3;
  resolveDisagreementConfig(out.disagreement);
  return out;
}

/* ─────────────────────────────── types ─────────────────────────────── */

export interface StateBox {
  price: number;
  low: number;
  high: number;
  ask: number;
  bid: number;
  volume: number;
  delta: number;
  effort: number;
  state: BoxState;
}

export type MigrationKind = 'UP' | 'DOWN' | 'STATIONARY' | 'EMERGING' | 'DISAPPEARING' | 'ABSENT';

export interface StateMigration {
  /** Centre(t) − Centre(t−1) in price; null unless present in both candles. */
  raw: number | null;
  ticks: number | null;
  atr: number | null;
  kind: MigrationKind;
  /** UP ↔ DOWN against the last non-stationary move of this state. */
  directionChange: boolean;
}

export type TransitionLabel = `${BoxState}→${BoxState}`;
export const MEANINGFUL_TRANSITIONS: TransitionLabel[] = ['SD→BA', 'BD→SA', 'BA→BA', 'SA→SA', 'BA→BD', 'SA→SD', 'BD→BD', 'SD→SD'];
/** The four shown on the chart. */
export const CHART_TRANSITIONS: TransitionLabel[] = ['SD→BA', 'BD→SA', 'BA→BD', 'SA→SD'];

export interface BoxTransition {
  /** Current box (price zone in this candle). */
  low: number;
  high: number;
  price: number;
  prevLow: number;
  prevHigh: number;
  prevState: BoxState;
  state: BoxState;
  label: TransitionLabel;
  prevDelta: number;
  delta: number;
  /** Overlap / shorter box height, in [0, 1]; 0 when matched by tolerance only. */
  overlap: number;
  /** |D| − |D_prev|. */
  effortChange: number;
  /** Close(t) − Close(t−1). */
  closeChange: number;
  /** Consecutive candles this zone has held `state`, this one included. */
  consecutive: number;
  /** Same box boundaries as the previous candle's box. */
  samePrice: boolean;
  /** In MEANINGFUL_TRANSITIONS and passes the effort / volume thresholds. */
  meaningful: boolean;
}

export type Resolution = 'DELAYED_BA' | 'DELAYED_BD' | 'DELAYED_SA' | 'DELAYED_SD' | 'EXPIRED';

export interface PendingUnresolved {
  originTime: number;
  low: number;
  high: number;
  delta: number;
  volume: number;
  /** +1 unresolved buying, −1 unresolved selling. */
  direction: 1 | -1;
  /** The original classification, never overwritten. */
  state: 'UB' | 'US';
  /** Completed candles observed since the origin candle. */
  elapsed: number;
}

export interface UnresolvedResolution extends PendingUnresolved {
  resolution: Resolution;
  /** The candle whose close resolved (or expired) it. */
  resolvedTime: number;
}

export interface UnresolvedStats {
  /** Cumulative since the first analysed candle. */
  created: number;
  resolved: number;
  expired: number;
  pending: number;
  resolutionRate: number | null;
  avgResolutionCandles: number | null;
  delayedAgreementEffort: number;
  delayedDisagreementEffort: number;
  pendingEffort: number;
  delayedBA: number;
  delayedBD: number;
  delayedSA: number;
  delayedSD: number;
}

export interface MigrationWindowStats {
  size: number;
  /** Mean migration in ticks per candle over present pairs. */
  velocity: Record<MigratingState, number | null>;
  /** Last migration − previous migration (ticks). */
  acceleration: Record<MigratingState, number | null>;
  /** Least-squares slope of the centre, ticks per candle. */
  centreSlope: Record<MigratingState, number | null>;
  /** Share of defined migrations with the sign of their sum. */
  persistence: Record<MigratingState, number | null>;
  direction: Record<MigratingState, 'UP' | 'DOWN' | 'FLAT' | null>;
  /** Slope of the state's ratio per candle. */
  strengthSlope: Record<MigratingState, number | null>;
  /** Candles where the state is present. */
  presentCount: Record<MigratingState, number>;
}

export type AgreementPatternId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G';
export const AGREEMENT_PATTERN_IDS: AgreementPatternId[] = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];

export interface AgreementPatternWindow {
  window: number;
  conditions: PatternCondition[];
  matching: number;
  contradicting: number;
  evaluable: number;
  matchingCandles: number;
  validCandles: number;
  persistence: number | null;
  run: number;
  state: ContextState;
  previousState: ContextState | null;
}

export interface AgreementPattern {
  id: AgreementPatternId;
  name: string;
  windows: Record<number, AgreementPatternWindow>;
}

export type MarketState =
  | 'BULLISH_EMERGING'
  | 'BULLISH_CONTINUATION'
  | 'BULLISH_WEAKENING'
  | 'BEARISH_EMERGING'
  | 'BEARISH_CONTINUATION'
  | 'BEARISH_WEAKENING'
  | 'CONFLICTING'
  | 'UNRESOLVED'
  | 'INSUFFICIENT_DATA';

export interface MarketStateResult {
  state: MarketState;
  previous: MarketState | null;
  /** Completed candles in this state, this one included. */
  duration: number;
  supporting: string[];
  contradicting: string[];
  reason: string;
}

export interface AgreementCandle {
  time: number;
  index: number;
  provisional: boolean;
  open: number;
  high: number;
  low: number;
  close: number;
  tick: number;
  atr: number | null;
  boxes: StateBox[];
  skippedBoxes: number;
  candleDelta: number;
  totalVolume: number;
  /** Σ|D| over valid boxes. Not total volume, not |candle Δ|. */
  totalEffort: number;
  strength: Record<BoxState, number>;
  ratio: Record<BoxState, number | null>;
  agreementBalance: number | null;
  disagreementBalance: number | null;
  unresolvedBalance: number | null;
  centers: Record<CenterState, number | null>;
  migration: Record<MigratingState, StateMigration>;
  transitions: BoxTransition[];
  /** Boxes with no overlapping box in the previous candle (new territory). */
  newTerritory: StateBox[];
  /** Pending unresolved boxes resolved or expired at this candle's close. */
  resolutions: UnresolvedResolution[];
  /** Still pending after this candle (this candle's own UB / US included). */
  pending: PendingUnresolved[];
  unresolvedStats: UnresolvedStats | null;
  windows: Record<number, MigrationWindowStats | null> | null;
  patterns: Record<AgreementPatternId, AgreementPattern> | null;
  machine: MarketStateResult | null;
}

export interface AgreementBar extends DisagreementBarInput {
  high: number;
  low: number;
  totalBuy?: number;
  totalSell?: number;
}

/* ────────────────────────── §2 / §3 per candle ────────────────────────── */

const zeroStates = (): Record<BoxState, number> => ({ BA: 0, SA: 0, BD: 0, SD: 0, UB: 0, US: 0, BAL: 0 });

export function stateBoxes(
  bar: Pick<AgreementBar, 'levels' | 'open' | 'close'>,
  disConfig: DisagreementConfig,
): { boxes: StateBox[]; skipped: number; totalVolume: number } {
  const { boxes, skipped, totalVolume } = classifyDisagreementBoxes(bar.levels, bar, disConfig);
  return {
    boxes: boxes.map((b: DisagreementBox) => ({
      price: b.price,
      low: b.low,
      high: b.high,
      ask: b.ask,
      bid: b.bid,
      volume: b.volume,
      delta: b.delta,
      effort: b.effort,
      state: boxState(b.delta, bar.close, b.low, b.high),
    })),
    skipped,
    totalVolume,
  };
}

export function stateStrength(boxes: StateBox[]) {
  const strength = zeroStates();
  let totalEffort = 0;
  const num: Record<CenterState, number> = { BA: 0, SA: 0, BD: 0, SD: 0, UB: 0, US: 0 };
  let candleDelta = 0;
  for (const b of boxes) {
    const abs = Math.abs(b.delta);
    strength[b.state] += abs;
    totalEffort += abs;
    candleDelta += b.delta;
    if (b.state !== 'BAL') num[b.state] += b.price * abs;
  }
  const ratio = {} as Record<BoxState, number | null>;
  for (const s of BOX_STATES) ratio[s] = totalEffort > 0 ? strength[s] / totalEffort : null;
  const centers = {} as Record<CenterState, number | null>;
  for (const s of CENTER_STATES) centers[s] = strength[s] > 0 ? clean(num[s] / strength[s]) : null;
  const bal = (a: BoxState, b: BoxState) => (ratio[a] == null || ratio[b] == null ? null : ratio[a]! - ratio[b]!);
  return {
    strength,
    ratio,
    totalEffort,
    candleDelta,
    centers,
    agreementBalance: bal('BA', 'SA'),
    disagreementBalance: bal('SD', 'BD'),
    unresolvedBalance: bal('UB', 'US'),
  };
}

/* ─────────────────────────────── §4 migration ─────────────────────────────── */

function present(c: Pick<AgreementCandle, 'ratio' | 'centers'> | null, s: MigratingState, cfg: AgreementConfig): boolean {
  return !!c && c.centers[s] != null && (c.ratio[s] ?? 0) >= cfg.presenceMin;
}

export function stateMigration(
  cur: Pick<AgreementCandle, 'ratio' | 'centers' | 'tick' | 'atr'>,
  prev: Pick<AgreementCandle, 'ratio' | 'centers' | 'migration'> | null,
  s: MigratingState,
  cfg: AgreementConfig,
): StateMigration {
  const now = present(cur, s, cfg);
  const before = present(prev, s, cfg);
  let lastDir: 'UP' | 'DOWN' | null = null;
  if (prev) {
    const pm = prev.migration[s];
    lastDir = pm.kind === 'UP' || pm.kind === 'DOWN' ? pm.kind : null;
  }
  if (!now && !before) return { raw: null, ticks: null, atr: null, kind: 'ABSENT', directionChange: false };
  if (now && !before) return { raw: null, ticks: null, atr: null, kind: prev ? 'EMERGING' : 'ABSENT', directionChange: false };
  if (!now && before) return { raw: null, ticks: null, atr: null, kind: 'DISAPPEARING', directionChange: false };
  const raw = clean(cur.centers[s]! - prev!.centers[s]!);
  const ticks = raw / cur.tick;
  const kind: MigrationKind = Math.abs(ticks) <= cfg.stationaryTicks ? 'STATIONARY' : raw > 0 ? 'UP' : 'DOWN';
  return {
    raw,
    ticks,
    atr: cur.atr == null ? null : raw / cur.atr,
    kind,
    directionChange: (kind === 'UP' || kind === 'DOWN') && lastDir != null && kind !== lastDir,
  };
}

function slope(values: Array<number | null>): number | null {
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  values.forEach((y, x) => {
    if (y == null || !Number.isFinite(y)) return;
    n++; sx += x; sy += y; sxx += x * x; sxy += x * y;
  });
  if (n < 2) return null;
  const den = n * sxx - sx * sx;
  return den === 0 ? null : (n * sxy - sx * sy) / den;
}

function mean(xs: Array<number | null>): number | null {
  const v = xs.filter(finite);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

const perState = <T,>(f: (s: MigratingState) => T): Record<MigratingState, T> =>
  ({ BA: f('BA'), SA: f('SA'), BD: f('BD'), SD: f('SD') });

export function migrationWindowStats(win: AgreementCandle[], cfg: AgreementConfig): MigrationWindowStats {
  const tick = win[win.length - 1]!.tick;
  return {
    size: win.length,
    velocity: perState((s) => mean(win.map((c) => c.migration[s].ticks))),
    acceleration: perState((s) => {
      const m = win.map((c) => c.migration[s].ticks).filter(finite);
      return m.length >= 2 ? m[m.length - 1]! - m[m.length - 2]! : null;
    }),
    centreSlope: perState((s) => slope(win.map((c) => (present(c, s, cfg) ? c.centers[s]! / tick : null)))),
    persistence: perState((s) => {
      const m = win.map((c) => c.migration[s].ticks).filter(finite).filter((x) => x !== 0);
      if (!m.length) return null;
      const sign = Math.sign(m.reduce((a, b) => a + b, 0));
      return sign === 0 ? 0 : m.filter((x) => Math.sign(x) === sign).length / m.length;
    }),
    direction: perState((s) => {
      const sl = slope(win.map((c) => (present(c, s, cfg) ? c.centers[s]! / tick : null)));
      if (sl == null) return null;
      return sl > cfg.slopeEpsTicks ? 'UP' : sl < -cfg.slopeEpsTicks ? 'DOWN' : 'FLAT';
    }),
    strengthSlope: perState((s) => slope(win.map((c) => c.ratio[s]))),
    presentCount: perState((s) => win.filter((c) => present(c, s, cfg)).length),
  };
}

/* ─────────────────────────────── §5 transitions ─────────────────────────────── */

function overlapShare(a: { low: number; high: number }, b: { low: number; high: number }): number {
  const lo = Math.max(a.low, b.low);
  const hi = Math.min(a.high, b.high);
  const shorter = Math.min(a.high - a.low, b.high - b.low);
  if (hi <= lo) return 0;
  return shorter > 0 ? Math.min(1, (hi - lo) / shorter) : 1;
}

/**
 * Match every current box to the previous candle's box with the largest price
 * overlap (actual intervals, never row indices). Boxes with no match are new
 * territory.
 */
export function boxTransitions(
  cur: Pick<AgreementCandle, 'boxes' | 'close' | 'totalEffort' | 'tick'>,
  prev: Pick<AgreementCandle, 'boxes' | 'close' | 'transitions'> | null,
  cfg: AgreementConfig,
): { transitions: BoxTransition[]; newTerritory: StateBox[] } {
  if (!prev) return { transitions: [], newTerritory: [] };
  const transitions: BoxTransition[] = [];
  const newTerritory: StateBox[] = [];
  const tol = cfg.toleranceTicks * cur.tick;
  for (const b of cur.boxes) {
    let best: StateBox | null = null;
    let bestOv = -1;
    let bestDist = Infinity;
    for (const p of prev.boxes) {
      const ov = overlapShare(b, p);
      if (ov >= cfg.overlapMin) {
        if (ov > bestOv || (ov === bestOv && Math.abs(p.price - b.price) < bestDist)) {
          best = p;
          bestOv = ov;
          bestDist = Math.abs(p.price - b.price);
        }
      } else if (tol > 0 && bestOv < cfg.overlapMin) {
        const gap = Math.max(p.low - b.high, b.low - p.high, 0);
        const dist = Math.abs(p.price - b.price);
        if (gap <= tol && dist < bestDist && bestOv <= 0) {
          best = p;
          bestOv = 0;
          bestDist = dist;
        }
      }
    }
    if (!best) {
      newTerritory.push(b);
      continue;
    }
    const prevT = prev.transitions.find((t) => t.low === best!.low && t.high === best!.high);
    const consecutive = best.state === b.state ? (prevT && prevT.state === best.state ? prevT.consecutive : 1) + 1 : 1;
    const label = `${best.state}→${b.state}` as TransitionLabel;
    const share = cur.totalEffort > 0 ? Math.abs(b.delta) / cur.totalEffort : 0;
    transitions.push({
      low: b.low,
      high: b.high,
      price: b.price,
      prevLow: best.low,
      prevHigh: best.high,
      prevState: best.state,
      state: b.state,
      label,
      prevDelta: best.delta,
      delta: b.delta,
      overlap: Math.max(0, bestOv),
      effortChange: Math.abs(b.delta) - Math.abs(best.delta),
      closeChange: clean(cur.close - prev.close),
      consecutive,
      samePrice: best.low === b.low && best.high === b.high,
      meaningful: MEANINGFUL_TRANSITIONS.includes(label) && share >= cfg.transitionMinEffortShare && b.volume >= cfg.transitionMinVolume,
    });
  }
  return { transitions, newTerritory };
}

/* ─────────────────────────── §6 unresolved memory ─────────────────────────── */

/**
 * Evaluate pending boxes against one completed candle's close. The first close
 * outside the original box resolves it; a close inside keeps it pending; after
 * `expiry` candles without exit it expires. The original entry is never edited:
 * a resolution is a new record stamped with the resolving candle's time.
 */
export function resolvePending(
  pending: PendingUnresolved[],
  close: number,
  time: number,
  expiry: number,
): { stillPending: PendingUnresolved[]; resolutions: UnresolvedResolution[] } {
  const stillPending: PendingUnresolved[] = [];
  const resolutions: UnresolvedResolution[] = [];
  for (const p of pending) {
    const elapsed = p.elapsed + 1;
    let resolution: Resolution | null = null;
    if (close > p.high) resolution = p.direction > 0 ? 'DELAYED_BA' : 'DELAYED_SD';
    else if (close < p.low) resolution = p.direction > 0 ? 'DELAYED_BD' : 'DELAYED_SA';
    else if (elapsed >= expiry) resolution = 'EXPIRED';
    if (resolution) resolutions.push({ ...p, elapsed, resolution, resolvedTime: time });
    else stillPending.push({ ...p, elapsed });
  }
  return { stillPending, resolutions };
}

const EMPTY_STATS = (): UnresolvedStats => ({
  created: 0, resolved: 0, expired: 0, pending: 0, resolutionRate: null, avgResolutionCandles: null,
  delayedAgreementEffort: 0, delayedDisagreementEffort: 0, pendingEffort: 0,
  delayedBA: 0, delayedBD: 0, delayedSA: 0, delayedSD: 0,
});

function nextStats(prev: UnresolvedStats, created: number, resolutions: UnresolvedResolution[], pending: PendingUnresolved[], sumElapsed: number): UnresolvedStats {
  const s = { ...prev };
  s.created += created;
  for (const r of resolutions) {
    if (r.resolution === 'EXPIRED') {
      s.expired++;
      continue;
    }
    s.resolved++;
    const abs = Math.abs(r.delta);
    if (r.resolution === 'DELAYED_BA' || r.resolution === 'DELAYED_SA') s.delayedAgreementEffort += abs;
    else s.delayedDisagreementEffort += abs;
    if (r.resolution === 'DELAYED_BA') s.delayedBA++;
    if (r.resolution === 'DELAYED_BD') s.delayedBD++;
    if (r.resolution === 'DELAYED_SA') s.delayedSA++;
    if (r.resolution === 'DELAYED_SD') s.delayedSD++;
  }
  s.pending = pending.length;
  s.pendingEffort = pending.reduce((a, p) => a + Math.abs(p.delta), 0);
  const closed = s.resolved + s.expired;
  s.resolutionRate = closed > 0 ? s.resolved / closed : null;
  s.avgResolutionCandles = s.resolved > 0 ? sumElapsed / s.resolved : null;
  return s;
}

/* ─────────────────────────────── §7 patterns ─────────────────────────────── */

export const AGREEMENT_PATTERN_NAMES: Record<AgreementPatternId, { name: string; short: string }> = {
  A: { name: 'Bullish continuation', short: 'BULL CONT' },
  B: { name: 'Bearish continuation', short: 'BEAR CONT' },
  C: { name: 'Bullish reversal candidate', short: 'BULL REV?' },
  D: { name: 'Bearish reversal candidate', short: 'BEAR REV?' },
  E: { name: 'Buying weakness', short: 'BUY WEAK' },
  F: { name: 'Selling weakness', short: 'SELL WEAK' },
  G: { name: 'Uncertain market', short: 'UNCERTAIN' },
};

function cond(id: string, text: string, status: ConditionStatus, value: number | null): PatternCondition {
  return { id, text, status, value: value == null || !Number.isFinite(value) ? null : value };
}

function slopeCond(id: string, text: string, s: number | null, eps: number, want: 1 | -1): PatternCondition {
  if (s == null) return cond(id, text, 'NA', null);
  if (want * s > eps) return cond(id, text, 'MATCH', s);
  if (want * s < -eps) return cond(id, text, 'CONTRA', s);
  return cond(id, text, 'NEUTRAL', s);
}

interface PatternCtx {
  win: AgreementCandle[];
  cfg: AgreementConfig;
  /** Resolutions inside the window (by resolvedTime). */
  resolutions: UnresolvedResolution[];
}

function closeAtr(win: AgreementCandle[]): Array<number | null> {
  return win.map((c) => (c.atr == null ? null : c.close / c.atr));
}

function structural(win: AgreementCandle[]): Array<number | null> {
  return win.map((c, k) => (k === 0 || c.atr == null ? null : (c.close - win[k - 1]!.close) / c.atr));
}

/**
 * Exact conditions for one pattern over one window (see reports/agreement-migration.md).
 * A confirmation that needs a later close is evaluated at the latest candle's close:
 * the window ends at the detection candle, so nothing is marked earlier.
 */
function agreementConditions(id: AgreementPatternId, { win, cfg, resolutions }: PatternCtx): PatternCondition[] {
  const last = win[win.length - 1]!;
  const tick = last.tick;
  const earlier = win.slice(0, -1);
  switch (id) {
    case 'A':
    case 'B': {
      const bull = id === 'A';
      const ag: MigratingState = bull ? 'BA' : 'SA';
      const dis: MigratingState = bull ? 'BD' : 'SD';
      const dir: 1 | -1 = bull ? 1 : -1;
      const centre = slope(win.map((c) => (present(c, ag, cfg) ? c.centers[ag]! / tick : null)));
      const str = slope(win.map((c) => c.ratio[ag]));
      const strMean = mean(win.map((c) => c.ratio[ag]));
      let strength: PatternCondition;
      const sText = `${ag} strength persists or increases`;
      if (str == null || strMean == null) strength = cond('strength', sText, 'NA', null);
      else if (strMean >= cfg.presenceMin && str >= -cfg.slopeEpsRatio) strength = cond('strength', sText, 'MATCH', str);
      else if (str < -cfg.slopeEpsRatio || strMean < cfg.presenceMin) strength = cond('strength', sText, 'CONTRA', str);
      else strength = cond('strength', sText, 'NEUTRAL', str);
      const disMean = mean(win.map((c) => c.ratio[dis]));
      const res = resolutions.filter((r) => r.direction === dir && r.resolution !== 'EXPIRED');
      const good = res.filter((r) => r.resolution === (bull ? 'DELAYED_BA' : 'DELAYED_SA')).length;
      const bad = res.length - good;
      return [
        slopeCond('migration', `${ag} centre migrates ${bull ? 'up' : 'down'}`, centre, cfg.slopeEpsTicks, dir),
        strength,
        slopeCond('territory', `closes establish ${bull ? 'higher' : 'lower'} territory`, slope(closeAtr(win)), cfg.slopeEpsAtr, dir),
        disMean == null ? cond('disagreement', `${dis} limited`, 'NA', null)
          : cond('disagreement', `${dis} limited`, disMean <= cfg.disagreementLimit ? 'MATCH' : 'CONTRA', disMean),
        res.length === 0 ? cond('unresolved', `unresolved ${bull ? 'buying' : 'selling'} resolves ${bull ? 'up' : 'down'}`, 'NA', null)
          : cond('unresolved', `unresolved ${bull ? 'buying' : 'selling'} resolves ${bull ? 'up' : 'down'}`, good > bad ? 'MATCH' : good < bad ? 'CONTRA' : 'NEUTRAL', good - bad),
      ];
    }
    case 'C':
    case 'D': {
      const bull = id === 'C';
      const dis: MigratingState = bull ? 'SD' : 'BD';
      const ag: MigratingState = bull ? 'BA' : 'SA';
      const hi = Math.max(...win.map((c) => c.high));
      const lo = Math.min(...win.map((c) => c.low));
      const mid = (hi + lo) / 2;
      // Earliest disagreement in the "wrong" half of the window's range.
      const k = earlier.findIndex((c) => present(c, dis, cfg) && (bull ? c.centers[dis]! <= mid : c.centers[dis]! >= mid));
      const zoneText = `${dis} develops in ${bull ? 'lower' : 'upper'} price zones`;
      if (k < 0) {
        return [
          cond('zone', zoneText, 'NEUTRAL', null),
          cond('overlap', `${ag} appears at overlapping zones`, 'NA', null),
          cond('progress', `${bull ? 'downward' : 'upward'} progress deteriorates`, 'NA', null),
          cond('follow', `closes subsequently move ${bull ? 'higher' : 'lower'}`, 'NA', null),
        ];
      }
      const src = win[k]!;
      const zone = src.boxes.filter((b) => b.state === dis);
      const later = win.slice(k + 1);
      const overlapHit = later.some((c) =>
        c.transitions.some((t) => t.label === `${dis}→${ag}`) ||
        c.boxes.some((b) => b.state === ag && zone.some((z) => overlapShare(b, z) >= cfg.overlapMin)));
      const s = structural(win);
      const h = Math.max(1, Math.floor(win.length / 2));
      const first = mean(s.slice(0, h));
      const second = mean(s.slice(h));
      let progress: PatternCondition;
      const pText = `${bull ? 'downward' : 'upward'} progress deteriorates`;
      if (first == null || second == null) progress = cond('progress', pText, 'NA', null);
      else {
        const d = bull ? second - first : first - second;
        const wasMoving = bull ? first < 0 : first > 0;
        progress = cond('progress', pText, wasMoving && d > cfg.slopeEpsAtr ? 'MATCH' : d < -cfg.slopeEpsAtr ? 'CONTRA' : 'NEUTRAL', d);
      }
      const follow = last.close - src.close;
      return [
        cond('zone', zoneText, 'MATCH', src.centers[dis]),
        cond('overlap', `${ag} appears at overlapping zones`, overlapHit ? 'MATCH' : 'NEUTRAL', overlapHit ? 1 : 0),
        progress,
        cond('follow', `closes subsequently move ${bull ? 'higher' : 'lower'}`, (bull ? follow > 0 : follow < 0) ? 'MATCH' : follow === 0 ? 'NEUTRAL' : 'CONTRA', follow),
      ];
    }
    case 'E':
    case 'F': {
      const buy = id === 'E';
      const ag: MigratingState = buy ? 'BA' : 'SA';
      const dis: MigratingState = buy ? 'BD' : 'SD';
      const dir = buy ? 1 : -1;
      const m = win.map((c) => c.migration[ag].ticks);
      const h = Math.max(1, Math.floor(win.length / 2));
      const m1 = mean(m.slice(0, h));
      const m2 = mean(m.slice(h));
      let slows: PatternCondition;
      const sText = `${ag} migration slows or stops`;
      if (m1 == null || m2 == null) slows = cond('slows', sText, 'NA', null);
      else if (dir * m1 > cfg.slopeEpsTicks && dir * m2 <= dir * m1 / 2) slows = cond('slows', sText, 'MATCH', m2 - m1);
      else if (dir * m2 > dir * m1 + cfg.slopeEpsTicks) slows = cond('slows', sText, 'CONTRA', m2 - m1);
      else slows = cond('slows', sText, 'NEUTRAL', m2 - m1);
      const deltaMean = mean(win.map((c) => c.candleDelta));
      const closes = win.map((c) => c.close);
      const ext = buy ? Math.max(...closes) : Math.min(...closes);
      const lastIsExt = last.close === ext;
      return [
        slows,
        slopeCond('disagreement', `${dis} increases`, slope(win.map((c) => c.ratio[dis])), cfg.slopeEpsRatio, 1),
        deltaMean == null ? cond('effort', `aggressive ${buy ? 'buying' : 'selling'} remains significant`, 'NA', null)
          : cond('effort', `aggressive ${buy ? 'buying' : 'selling'} remains significant`, dir * deltaMean > 0 ? 'MATCH' : 'CONTRA', deltaMean),
        cond('territory', `price fails to hold ${buy ? 'higher' : 'lower'} territory`, lastIsExt ? 'CONTRA' : 'MATCH', last.close - ext),
      ];
    }
    case 'G': {
      const un = mean(win.map((c) => (c.ratio.UB == null ? null : c.ratio.UB + (c.ratio.US ?? 0))));
      const ab = win.map((c) => c.agreementBalance).filter(finite).filter((x) => x !== 0);
      let flips = 0;
      for (let k = 1; k < ab.length; k++) if (Math.sign(ab[k]!) !== Math.sign(ab[k - 1]!)) flips++;
      const ch = win.slice(1).map((c, k) => Math.sign(c.close - win[k]!.close)).filter((x) => x !== 0);
      const sum = Math.sign(ch.reduce((a, b) => a + b, 0));
      const pers = ch.length ? ch.filter((x) => x === sum && sum !== 0).length / ch.length : null;
      const confirmed = win.filter((c) => present(c, 'BA', cfg) || present(c, 'SA', cfg)).length / win.length;
      return [
        un == null ? cond('unresolved', 'significant unresolved activity', 'NA', null)
          : cond('unresolved', 'significant unresolved activity', un >= cfg.unresolvedHigh ? 'MATCH' : un <= cfg.unresolvedHigh / 2 ? 'CONTRA' : 'NEUTRAL', un),
        ab.length < 2 ? cond('conflict', 'conflicting agreement migration', 'NA', null)
          : cond('conflict', 'conflicting agreement migration', flips >= 2 ? 'MATCH' : flips === 0 ? 'CONTRA' : 'NEUTRAL', flips),
        pers == null ? cond('persistence', 'weak directional persistence', 'NA', null)
          : cond('persistence', 'weak directional persistence', pers < cfg.persistenceMin ? 'MATCH' : 'CONTRA', pers),
        cond('confirmed', 'insufficient confirmed agreement', confirmed < 0.5 ? 'MATCH' : 'NEUTRAL', confirmed),
      ];
    }
    default:
      return [];
  }
}

function candleMatch(id: AgreementPatternId, c: AgreementCandle, prev: AgreementCandle | null, cfg: AgreementConfig): boolean | null {
  if (!prev) return null;
  switch (id) {
    case 'A': return c.migration.BA.kind === 'UP' && c.close > prev.close;
    case 'B': return c.migration.SA.kind === 'DOWN' && c.close < prev.close;
    case 'C': return c.transitions.some((t) => t.label === 'SD→BA');
    case 'D': return c.transitions.some((t) => t.label === 'BD→SA');
    case 'E': return c.ratio.BD == null ? null : (c.ratio.BD ?? 0) > (prev.ratio.BD ?? 0) && c.candleDelta > 0;
    case 'F': return c.ratio.SD == null ? null : (c.ratio.SD ?? 0) > (prev.ratio.SD ?? 0) && c.candleDelta < 0;
    case 'G': return c.ratio.UB == null ? null : (c.ratio.UB ?? 0) + (c.ratio.US ?? 0) >= cfg.unresolvedHigh;
    default: return null;
  }
}

export function agreementPatterns(
  completed: AgreementCandle[],
  i: number,
  allResolutions: UnresolvedResolution[],
  prevPatterns: Record<AgreementPatternId, AgreementPattern> | null,
  cfg: AgreementConfig,
): Record<AgreementPatternId, AgreementPattern> {
  const out = {} as Record<AgreementPatternId, AgreementPattern>;
  for (const id of AGREEMENT_PATTERN_IDS) out[id] = { id, name: AGREEMENT_PATTERN_NAMES[id].name, windows: {} };
  for (const n of cfg.windows) {
    const prevOf = (id: AgreementPatternId) => prevPatterns?.[id]?.windows[n] ?? null;
    if (i + 1 < n) {
      for (const id of AGREEMENT_PATTERN_IDS) {
        out[id].windows[n] = {
          window: n, conditions: [], matching: 0, contradicting: 0, evaluable: 0, matchingCandles: 0, validCandles: 0,
          persistence: null, run: 0, state: 'INSUFFICIENT_DATA', previousState: prevOf(id)?.state ?? null,
        };
      }
      continue;
    }
    const win = completed.slice(i + 1 - n, i + 1);
    const from = win[0]!.time;
    const to = win[win.length - 1]!.time;
    const resolutions = allResolutions.filter((r) => r.resolvedTime >= from && r.resolvedTime <= to);
    const valid = win.filter((c) => c.atr != null && c.totalEffort > 0).length;
    for (const id of AGREEMENT_PATTERN_IDS) {
      const conditions = agreementConditions(id, { win, cfg, resolutions });
      const matching = conditions.filter((c) => c.status === 'MATCH').length;
      const contradicting = conditions.filter((c) => c.status === 'CONTRA').length;
      const evaluable = conditions.filter((c) => c.status !== 'NA').length;
      const marks = win.map((c, k) => candleMatch(id, c, k > 0 ? win[k - 1]! : (completed[i - n] ?? null), cfg));
      const validCandles = marks.filter((m) => m != null).length;
      const hits = marks.filter((m) => m === true).length;
      let run = 0;
      for (let k = marks.length - 1; k >= 0 && marks[k] === true; k--) run++;
      const base = { window: n, matching, contradicting, evaluable, matchingCandles: hits, persistence: validCandles ? hits / validCandles : null, run };
      const prevW = prevOf(id);
      out[id].windows[n] = {
        ...base,
        conditions,
        validCandles,
        state: classifyContextState(base, valid, prevW, cfg.persistenceMin),
        previousState: prevW?.state ?? null,
      };
    }
  }
  return out;
}

/* ─────────────────────────── §8 state machine ─────────────────────────── */

const ACTIVE: ContextState[] = ['EMERGING', 'PERSISTENT', 'STRENGTHENING'];
const STRONG: ContextState[] = ['PERSISTENT', 'STRENGTHENING'];
const BULLISH: MarketState[] = ['BULLISH_EMERGING', 'BULLISH_CONTINUATION', 'BULLISH_WEAKENING'];
const BEARISH: MarketState[] = ['BEARISH_EMERGING', 'BEARISH_CONTINUATION', 'BEARISH_WEAKENING'];

/**
 * Deterministic market state from the primary-window pattern states.
 *
 *   INSUFFICIENT_DATA   primary window not yet filled, or every pattern INSUFFICIENT_DATA
 *   CONFLICTING         a bullish pattern (A or C) and a bearish one (B or D) are both active
 *   BULLISH_WEAKENING   bullish evidence and buying weakness (E) active; or previously bullish,
 *                       no bullish evidence left, and E active or A weakening
 *   BULLISH_CONTINUATION A persistent / strengthening
 *   BULLISH_EMERGING    A or C active otherwise
 *   (bearish mirror with B, D, F)
 *   UNRESOLVED          everything else, including G active with no directional evidence
 */
export function nextMarketState(
  patterns: Record<AgreementPatternId, AgreementPattern>,
  primaryWindow: number,
  prev: MarketStateResult | null,
): MarketStateResult {
  const st = (id: AgreementPatternId) => patterns[id].windows[primaryWindow]?.state ?? 'INSUFFICIENT_DATA';
  const act = (id: AgreementPatternId) => ACTIVE.includes(st(id));
  const previous = prev?.state ?? null;
  const supporting: string[] = [];
  const contradicting: string[] = [];
  const note = (ids: AgreementPatternId[], list: string[]) => {
    for (const id of ids) if (act(id)) list.push(`${id} ${AGREEMENT_PATTERN_NAMES[id].name} (${st(id)})`);
  };
  let state: MarketState;
  let reason: string;
  const bull = act('A') || act('C');
  const bear = act('B') || act('D');
  if (AGREEMENT_PATTERN_IDS.every((id) => st(id) === 'INSUFFICIENT_DATA')) {
    state = 'INSUFFICIENT_DATA';
    reason = `fewer than ${primaryWindow} completed candles with data`;
  } else if (bull && bear) {
    state = 'CONFLICTING';
    note(['A', 'C'], supporting);
    note(['B', 'D'], contradicting);
    reason = 'bullish and bearish patterns active together';
  } else if (bull) {
    note(['A', 'C'], supporting);
    note(['E', 'G'], contradicting);
    if (act('E')) {
      state = 'BULLISH_WEAKENING';
      reason = 'bullish pattern active but buying weakness present';
    } else if (STRONG.includes(st('A'))) {
      state = 'BULLISH_CONTINUATION';
      reason = 'bullish continuation persistent';
    } else {
      state = 'BULLISH_EMERGING';
      reason = act('C') && !act('A') ? 'bullish reversal candidate active' : 'bullish continuation emerging';
    }
  } else if (bear) {
    note(['B', 'D'], supporting);
    note(['F', 'G'], contradicting);
    if (act('F')) {
      state = 'BEARISH_WEAKENING';
      reason = 'bearish pattern active but selling weakness present';
    } else if (STRONG.includes(st('B'))) {
      state = 'BEARISH_CONTINUATION';
      reason = 'bearish continuation persistent';
    } else {
      state = 'BEARISH_EMERGING';
      reason = act('D') && !act('B') ? 'bearish reversal candidate active' : 'bearish continuation emerging';
    }
  } else if (previous && BULLISH.includes(previous) && (act('E') || st('A') === 'WEAKENING')) {
    state = 'BULLISH_WEAKENING';
    note(['E'], supporting);
    reason = 'bullish evidence faded; buying weakness or weakening continuation';
  } else if (previous && BEARISH.includes(previous) && (act('F') || st('B') === 'WEAKENING')) {
    state = 'BEARISH_WEAKENING';
    note(['F'], supporting);
    reason = 'bearish evidence faded; selling weakness or weakening continuation';
  } else {
    state = 'UNRESOLVED';
    note(['G'], supporting);
    reason = act('G') ? 'uncertain market: unresolved activity and conflicting migration' : 'no directional evidence';
  }
  return {
    state,
    previous,
    duration: previous === state ? (prev!.duration + 1) : 1,
    supporting,
    contradicting,
    reason: previous && previous !== state ? `${previous} → ${state}: ${reason}` : reason,
  };
}

/* ─────────────────────────── series & tracker ─────────────────────────── */

interface Carry {
  prev: AgreementCandle | null;
  pending: PendingUnresolved[];
  stats: UnresolvedStats;
  sumElapsed: number;
  resolutions: UnresolvedResolution[];
  completed: AgreementCandle[];
}

function cloneCarry(c: Carry): Carry {
  return { ...c, pending: [...c.pending], stats: { ...c.stats }, resolutions: [...c.resolutions], completed: [...c.completed] };
}

function fingerprint(bar: AgreementBar): string {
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

function buildCandle(bar: AgreementBar, index: number, bars: AgreementBar[], provisional: boolean, carry: Carry, cfg: AgreementConfig, disCfg: DisagreementConfig): AgreementCandle {
  const { boxes, skipped, totalVolume } = stateBoxes(bar, disCfg);
  const s = stateStrength(boxes);
  const tick = disCfg.tickSize ?? defaultTickSize(Math.abs(finite(bar.close) ? bar.close : 0));
  const atr = priorAtr(bars, index, cfg.atrLookback, cfg.minAtrBars);
  const base = {
    time: bar.time,
    index,
    provisional,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    tick,
    atr,
    boxes,
    skippedBoxes: skipped,
    candleDelta: s.candleDelta,
    totalVolume,
    totalEffort: s.totalEffort,
    strength: s.strength,
    ratio: s.ratio,
    agreementBalance: s.agreementBalance,
    disagreementBalance: s.disagreementBalance,
    unresolvedBalance: s.unresolvedBalance,
    centers: s.centers,
  };
  const migration = perState((st) => stateMigration(base, carry.prev, st, cfg));
  const { transitions, newTerritory } = boxTransitions(base, carry.prev, cfg);
  return {
    ...base,
    migration,
    transitions,
    newTerritory,
    resolutions: [],
    pending: carry.pending,
    unresolvedStats: null,
    windows: null,
    patterns: null,
    machine: null,
  };
}

function withLive(bar: AgreementBar, liveClose: number | null | undefined): AgreementBar {
  if (!finite(liveClose)) return bar;
  return { ...bar, close: liveClose, high: Math.max(bar.high, liveClose), low: Math.min(bar.low, liveClose) };
}

export interface AgreementOptions {
  lastIsLive?: boolean;
  liveClose?: number | null;
}

/**
 * Incremental, non-repainting analysis. A completed candle is computed once from
 * itself and earlier candles and then returned unchanged. It is rebuilt only when
 * its own inputs change (a data correction), and then every later completed
 * candle is rebuilt in order. The forming candle is recomputed on every update.
 */
export class AgreementTracker {
  readonly config: AgreementConfig;
  private disConfig: DisagreementConfig;
  private frozen = new Map<number, { key: string; candle: AgreementCandle; carry: Carry }>();

  constructor(config: Partial<AgreementConfig> = {}) {
    this.config = resolveAgreementConfig(config);
    this.disConfig = resolveDisagreementConfig(this.config.disagreement);
  }

  update(bars: AgreementBar[], options: AgreementOptions = {}): AgreementCandle[] {
    const cfg = this.config;
    const lastLive = !!options.lastIsLive && bars.length > 0;
    const out: AgreementCandle[] = [];
    let carry: Carry = { prev: null, pending: [], stats: EMPTY_STATS(), sumElapsed: 0, resolutions: [], completed: [] };
    let dirty = false;
    const seen = new Set<number>();
    for (let index = 0; index < bars.length; index++) {
      const raw = bars[index]!;
      if (lastLive && index === bars.length - 1) {
        out.push(buildCandle(withLive(raw, options.liveClose), index, bars, true, carry, cfg, this.disConfig));
        break;
      }
      seen.add(raw.time);
      const key = fingerprint(raw);
      const hit = this.frozen.get(raw.time);
      if (hit && !dirty && hit.key === key) {
        hit.candle.index = index;
        out.push(hit.candle);
        carry = cloneCarry(hit.carry);
        continue;
      }
      if (hit) dirty = true;
      const c = buildCandle(raw, index, bars, false, carry, cfg, this.disConfig);
      // §6: earlier pending boxes meet this close first; this candle's own UB / US join afterwards.
      const { stillPending, resolutions } = resolvePending(carry.pending, c.close, c.time, cfg.unresolvedExpiry);
      const created: PendingUnresolved[] = c.boxes
        .filter((b) => b.state === 'UB' || b.state === 'US')
        .map((b) => ({ originTime: c.time, low: b.low, high: b.high, delta: b.delta, volume: b.volume, direction: b.state === 'UB' ? 1 : -1, state: b.state as 'UB' | 'US', elapsed: 0 }));
      const pending = [...stillPending, ...created];
      const sumElapsed = carry.sumElapsed + resolutions.filter((r) => r.resolution !== 'EXPIRED').reduce((a, r) => a + r.elapsed, 0);
      c.resolutions = resolutions;
      c.pending = pending;
      c.unresolvedStats = nextStats(carry.stats, created.length, resolutions, pending, sumElapsed);
      const completed = [...carry.completed, c];
      const allResolutions = [...carry.resolutions, ...resolutions];
      const i = completed.length - 1;
      c.windows = {};
      for (const n of cfg.windows) c.windows[n] = i + 1 >= n ? migrationWindowStats(completed.slice(i + 1 - n, i + 1), cfg) : null;
      c.patterns = agreementPatterns(completed, i, allResolutions, carry.prev?.patterns ?? null, cfg);
      c.machine = nextMarketState(c.patterns, cfg.primaryWindow, carry.prev?.machine ?? null);
      carry = {
        prev: c,
        pending,
        stats: c.unresolvedStats,
        sumElapsed,
        // Keep only what later windows can reach.
        resolutions: allResolutions.slice(-500),
        completed: completed.slice(-Math.max(...cfg.windows, 2)),
      };
      this.frozen.set(raw.time, { key, candle: c, carry: cloneCarry(carry) });
      out.push(c);
    }
    for (const t of this.frozen.keys()) if (!seen.has(t)) this.frozen.delete(t);
    return out;
  }
}

export function analyzeAgreement(bars: AgreementBar[], options: AgreementOptions & { config?: Partial<AgreementConfig> } = {}): AgreementCandle[] {
  return new AgreementTracker(options.config).update(bars, options);
}

/** Layer E panel values for one candle. */
export function agreementPanel(c: AgreementCandle, cfg: AgreementConfig = AGREEMENT_DEFAULTS) {
  const w = c.windows?.[cfg.primaryWindow] ?? null;
  const mig = (s: MigratingState) => {
    const d = w?.direction[s];
    return d == null ? null : d;
  };
  const machine = c.machine;
  const head = c.patterns
    ? AGREEMENT_PATTERN_IDS.map((id) => c.patterns![id].windows[cfg.primaryWindow]).find((x) => x && ACTIVE.includes(x.state)) ?? null
    : null;
  return {
    baMigration: mig('BA'),
    saMigration: mig('SA'),
    agreementBalance: c.agreementBalance,
    disagreementBalance: c.disagreementBalance,
    unresolvedEffort: c.ratio.UB == null ? null : (c.ratio.UB ?? 0) + (c.ratio.US ?? 0),
    persistence: head ? { matching: head.matchingCandles, valid: head.validCandles } : null,
    marketState: c.provisional ? null : (machine?.state ?? null),
  };
}
