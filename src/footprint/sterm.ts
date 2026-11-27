/**
 * STERM — Spatiotemporal Effort–Response Model (research layer).
 *
 * Treats the footprint as a field over (candle, price row) instead of a list of
 * independent candles:
 *
 *   §3  Effort grid      A, B, D = A−B, V = A+B, E = D/(V+ε) per aligned price row.
 *   §4  Effort–response  R = (Close − p)/ATR(t−1)  (a completed-candle PROXY, not an
 *                        event-based response), R̂ = f(E, V) fitted online on PAST bars
 *                        only, U = R − R̂ (unexpected response).
 *   §5  Spatial kernel   Gaussian blend across neighbouring rows (mask-aware ratio).
 *   §6  Price memory     H(t,p) = α·H(t−1,p) + F(t,p) per channel, plus invalidation
 *                        when later closes break through a defended level.
 *   §8  Sequence trends  slopes/acceleration of effort, response, effectiveness and
 *                        surprise over the last N candles (keeps ordering: a rising vs
 *                        falling response path with the same endpoint differ).
 *   §9  Transitions      P(next state | current state) from the app's existing labels,
 *                        counted only from transitions already completed.
 *
 * Nothing here is a validated signal. "Absorption" values are proxies derived
 * from footprint + candle close, not confirmed absorption events.
 */

export interface StermLevelInput {
  price: number;
  buy: number;
  sell: number;
}

export interface StermBarInput {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Array of levels, or the app's `Map<string, level>`. */
  levels: Iterable<StermLevelInput> | Map<string, StermLevelInput>;
}

export interface StermConfig {
  /** λ — memory decay per candle; α = exp(−λ). */
  decay: number;
  /** ATR lookback (candles, prior bars only). */
  atrLookback: number;
  minAtrBars: number;
  /** §8 window (candles). */
  trendWindow: number;
  /** Half-life (candles) of the online expected-response fit. */
  fitHalfLife: number;
  /** Minimum past level observations before R̂ / U are reported. */
  minFitObs: number;
  /** A close this many ATR through a defended level weakens its absorption memory. */
  invalidateAtr: number;
  /** Fraction of absorption memory kept after invalidation. */
  invalidateKeep: number;
  /** Rows whose visit memory falls below this are dropped. */
  pruneBelow: number;
}

export const STERM_DEFAULTS: StermConfig = {
  decay: 0.08,
  atrLookback: 14,
  minAtrBars: 3,
  trendWindow: 6,
  fitHalfLife: 150,
  minFitObs: 40,
  invalidateAtr: 0.25,
  invalidateKeep: 0.35,
  pruneBelow: 0.02,
};

/** Memory channel order inside each row's Float32Array. */
export const MEM = {
  buy: 0,
  sell: 1,
  buyAbs: 2,
  sellAbs: 3,
  buyEff: 4,
  sellEff: 5,
  accept: 6,
  reject: 7,
  visits: 8,
} as const;
export const MEM_CHANNELS = 9;

export interface StermLevel {
  row: number;
  price: number;
  /** Aggressive buy volume. */
  A: number;
  /** Aggressive sell volume. */
  B: number;
  D: number;
  V: number;
  /** Normalised effort in [−1, 1]. */
  E: number;
  /** Response proxy (Close − p)/ATR; null without ATR. */
  R: number | null;
  Rexp: number | null;
  U: number | null;
  /** Volume-weighted proxies (dimensionless). */
  buyAbs: number;
  sellAbs: number;
  buyEff: number;
  sellEff: number;
}

export interface StermTrend {
  n: number;
  /** +1 buyers dominate effort over the window, −1 sellers, 0 balanced. */
  dir: -1 | 0 | 1;
  meanEffort: number;
  /** Slope per candle of effort in the dominant direction. */
  effortSlope: number;
  /** Slope per candle of raw response (ATR). */
  responseSlope: number;
  /** Slope per candle of response in the effort direction (effectiveness). */
  effSlope: number;
  surpriseSlope: number | null;
  effortAccel: number;
  responseAccel: number;
  /** Effort rising while effectiveness falls. */
  divergence: boolean;
  buyAbsBars: number;
  sellAbsBars: number;
  label: string;
  tone: 'bull' | 'bear' | 'warn' | 'neutral';
}

export interface StermBar {
  time: number;
  atr: number | null;
  levels: StermLevel[];
  /** Bar-level effort ΣD/ΣV. */
  effort: number;
  /** Bar-level response (Close − Open)/ATR. */
  response: number | null;
  /** Volume-weighted mean U across the bar's levels. */
  surprise: number | null;
  absBuy: number;
  absSell: number;
  effBuy: number;
  effSell: number;
  /** Memory at the close of this bar, keyed by row. */
  memory: Map<number, Float32Array>;
  trend: StermTrend | null;
  provisional: boolean;
}

const EPS = 1e-9;

function levelIter(levels: StermBarInput['levels']): Iterable<StermLevelInput> {
  return levels instanceof Map ? levels.values() : levels;
}

/** §3 — aggregate a bar's levels onto integer rows `round(price / bucket)`. */
export function alignLevels(bar: StermBarInput, bucket: number): Map<number, { A: number; B: number }> {
  const rows = new Map<number, { A: number; B: number }>();
  for (const lv of levelIter(bar.levels)) {
    const buy = Number(lv.buy) || 0;
    const sell = Number(lv.sell) || 0;
    if (buy <= 0 && sell <= 0) continue;
    const row = Math.round(Number(lv.price) / bucket);
    if (!Number.isFinite(row)) continue;
    const cur = rows.get(row);
    if (cur) {
      cur.A += buy;
      cur.B += sell;
    } else rows.set(row, { A: buy, B: sell });
  }
  return rows;
}

/** ATR from bars strictly before `index` (no look-ahead). */
export function stermPriorAtr(bars: StermBarInput[], index: number, lookback: number, minBars: number): number | null {
  let sum = 0;
  let n = 0;
  for (let i = Math.max(0, index - lookback); i < index; i++) {
    const b = bars[i]!;
    if (!(b.high >= b.low)) continue;
    const pc = i > 0 ? bars[i - 1]!.close : NaN;
    const hl = b.high - b.low;
    sum += Number.isFinite(pc) ? Math.max(hl, Math.abs(b.high - pc), Math.abs(b.low - pc)) : hl;
    n += 1;
  }
  if (n < minBars) return null;
  const atr = sum / n;
  return atr > 0 ? atr : null;
}

/** OLS slope of ys against 0..n−1. */
export function slope(ys: number[]): number {
  const n = ys.length;
  if (n < 2) return 0;
  const mx = (n - 1) / 2;
  let my = 0;
  for (const y of ys) my += y;
  my /= n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - mx) * (ys[i]! - my);
    den += (i - mx) ** 2;
  }
  return den > 0 ? num / den : 0;
}

/**
 * §5 — mask-aware Gaussian ratio Σ W·num / (Σ W·den + ε) over neighbouring rows.
 * Unvisited rows contribute nothing to either side, so they never read as "zero delta".
 */
export function spatialRatio(
  num: Map<number, number>,
  den: Map<number, number>,
  sigmaRows: number,
  rows: Iterable<number>,
): Map<number, number> {
  const out = new Map<number, number>();
  const reach = Math.max(1, Math.ceil(sigmaRows * 3));
  const s2 = 2 * sigmaRows * sigmaRows;
  for (const r of rows) {
    let n = 0;
    let d = 0;
    for (let q = r - reach; q <= r + reach; q++) {
      const dv = den.get(q);
      if (dv == null) continue;
      const w = sigmaRows > 0 ? Math.exp(-((r - q) ** 2) / s2) : q === r ? 1 : 0;
      n += w * (num.get(q) ?? 0);
      d += w * dv;
    }
    if (d > 0) out.set(r, n / (d + EPS));
  }
  return out;
}

/** Exponentially-forgotten weighted least squares for R̂ = β·[1, E, E·g]. */
class OnlineFit {
  private xtx = new Float64Array(9);
  private xty = new Float64Array(3);
  obs = 0;
  constructor(private forget: number) {}

  decayBar(): void {
    for (let i = 0; i < 9; i++) this.xtx[i]! *= this.forget;
    for (let i = 0; i < 3; i++) this.xty[i]! *= this.forget;
  }

  add(x: [number, number, number], y: number, w: number): void {
    for (let i = 0; i < 3; i++) {
      this.xty[i]! += w * x[i]! * y;
      for (let j = 0; j < 3; j++) this.xtx[i * 3 + j]! += w * x[i]! * x[j]!;
    }
    this.obs += 1;
  }

  coef(): [number, number, number] | null {
    const a = Array.from(this.xtx);
    const b = Array.from(this.xty);
    const ridge = 1e-3 * (a[0]! + a[4]! + a[8]! + 1);
    a[0]! += ridge;
    a[4]! += ridge;
    a[8]! += ridge;
    // Gaussian elimination with partial pivoting (3×3).
    const m = [
      [a[0]!, a[1]!, a[2]!, b[0]!],
      [a[3]!, a[4]!, a[5]!, b[1]!],
      [a[6]!, a[7]!, a[8]!, b[2]!],
    ];
    for (let c = 0; c < 3; c++) {
      let p = c;
      for (let r = c + 1; r < 3; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[p]![c]!)) p = r;
      if (Math.abs(m[p]![c]!) < 1e-12) return null;
      [m[c], m[p]] = [m[p]!, m[c]!];
      for (let r = 0; r < 3; r++) {
        if (r === c) continue;
        const f = m[r]![c]! / m[c]![c]!;
        for (let k = c; k < 4; k++) m[r]![k]! -= f * m[c]![k]!;
      }
    }
    return [m[0]![3]! / m[0]![0]!, m[1]![3]! / m[1]![1]!, m[2]![3]! / m[2]![2]!];
  }

  clone(): OnlineFit {
    const f = new OnlineFit(this.forget);
    f.xtx.set(this.xtx);
    f.xty.set(this.xty);
    f.obs = this.obs;
    return f;
  }
}

interface EngineState {
  memory: Map<number, Float32Array>;
  fit: OnlineFit;
  vbar: number | null;
}

function cloneState(s: EngineState): EngineState {
  const memory = new Map<number, Float32Array>();
  for (const [r, v] of s.memory) memory.set(r, v.slice());
  return { memory, fit: s.fit.clone(), vbar: s.vbar };
}

function snapshot(memory: Map<number, Float32Array>): Map<number, Float32Array> {
  const out = new Map<number, Float32Array>();
  for (const [r, v] of memory) out.set(r, v.slice());
  return out;
}

/** §8 — sequential effort–response dynamics over the window ending at `end` (inclusive). */
export function computeTrend(rows: StermBar[], end: number, window: number): StermTrend | null {
  const seq = rows.slice(Math.max(0, end - window + 1), end + 1).filter((b) => b.response != null);
  const n = seq.length;
  if (n < Math.min(4, window)) return null;
  const e = seq.map((b) => b.effort);
  const r = seq.map((b) => b.response as number);
  const meanEffort = e.reduce((s, v) => s + v, 0) / n;
  const dir: -1 | 0 | 1 = meanEffort >= 0.05 ? 1 : meanEffort <= -0.05 ? -1 : 0;
  const d = dir === 0 ? 1 : dir;
  const effortSlope = slope(e.map((v) => v * d));
  const responseSlope = slope(r);
  const effSlope = slope(r.map((v) => v * d));
  const us = seq.map((b) => b.surprise);
  const surpriseSlope = us.every((u) => u != null) ? slope(us as number[]) : null;
  const h = Math.floor(n / 2);
  const effortAccel = slope(e.slice(h).map((v) => v * d)) - slope(e.slice(0, n - h).map((v) => v * d));
  const responseAccel = slope(r.slice(h)) - slope(r.slice(0, n - h));
  const tau = 0.05;
  const divergence = dir !== 0 && effortSlope > 0.02 && effSlope < -tau;
  const buyAbsBars = seq.filter((b) => b.absBuy > b.effBuy && b.absBuy > 0.05).length;
  const sellAbsBars = seq.filter((b) => b.absSell > b.effSell && b.absSell > 0.05).length;

  let label: string;
  let tone: StermTrend['tone'];
  if (dir === 0) {
    label = 'BALANCED';
    tone = 'neutral';
  } else {
    const side = dir > 0 ? 'BUY' : 'SELL';
    if (effSlope > tau) {
      label = `${side} EFF ↑`;
      tone = dir > 0 ? 'bull' : 'bear';
    } else if (effSlope < -tau) {
      label = `${side} EFF ↓`;
      tone = 'warn';
    } else {
      label = `${side} EFF →`;
      tone = 'neutral';
    }
    if (divergence) label += ' DIV';
  }
  return {
    n,
    dir,
    meanEffort,
    effortSlope,
    responseSlope,
    effSlope,
    surpriseSlope,
    effortAccel,
    responseAccel,
    divergence,
    buyAbsBars,
    sellAbsBars,
    label,
    tone,
  };
}

/**
 * Incremental engine. Closed bars are committed once; a provisional (live) last
 * bar is evaluated on a cloned state so it never leaks into later candles.
 */
export class StermEngine {
  readonly cfg: StermConfig;
  private bucket = NaN;
  private committed: StermBar[] = [];
  private sig: string[] = [];
  private state: EngineState;

  constructor(cfg: Partial<StermConfig> = {}) {
    this.cfg = { ...STERM_DEFAULTS, ...cfg };
    this.state = this.freshState();
  }

  private freshState(): EngineState {
    const forget = Math.pow(0.5, 1 / Math.max(1, this.cfg.fitHalfLife));
    return { memory: new Map(), fit: new OnlineFit(forget), vbar: null };
  }

  private reset(bucket: number): void {
    this.bucket = bucket;
    this.committed = [];
    this.sig = [];
    this.state = this.freshState();
  }

  /** Results aligned 1:1 with `bars` (sorted ascending by time). */
  compute(bars: StermBarInput[], bucket: number, opts: { provisionalLast?: boolean } = {}): StermBar[] {
    if (!(bucket > 0) || bars.length === 0) return [];
    const provisional = !!opts.provisionalLast;
    const closedCount = provisional ? bars.length - 1 : bars.length;

    let valid = bucket === this.bucket && this.committed.length <= closedCount;
    for (let i = 0; valid && i < this.committed.length; i++) {
      if (this.sig[i] !== barSig(bars[i]!)) valid = false;
    }
    if (!valid) this.reset(bucket);

    for (let i = this.committed.length; i < closedCount; i++) {
      const row = this.step(bars, i, this.state, false);
      this.committed.push(row);
      this.sig.push(barSig(bars[i]!));
      row.trend = computeTrend(this.committed, i, this.cfg.trendWindow);
    }
    if (!provisional) return this.committed.slice();
    const tmp = cloneState(this.state);
    const live = this.step(bars, bars.length - 1, tmp, true);
    const out = this.committed.slice();
    out.push(live);
    live.trend = computeTrend(out, out.length - 1, this.cfg.trendWindow);
    return out;
  }

  private step(bars: StermBarInput[], i: number, st: EngineState, provisional: boolean): StermBar {
    const cfg = this.cfg;
    const bar = bars[i]!;
    const bucket = this.bucket;
    const atr = stermPriorAtr(bars, i, cfg.atrLookback, cfg.minAtrBars);
    const rows = alignLevels(bar, bucket);

    let sumV = 0;
    for (const { A, B } of rows.values()) sumV += A + B;
    const meanV = rows.size ? sumV / rows.size : 0;
    // Prior-bar volume scale; the very first bar has to use its own.
    const vbar = st.vbar ?? (meanV || 1);
    const coef = st.fit.obs >= cfg.minFitObs ? st.fit.coef() : null;

    const levels: StermLevel[] = [];
    let sumD = 0;
    let uNum = 0;
    let uDen = 0;
    let absBuy = 0;
    let absSell = 0;
    let effBuy = 0;
    let effSell = 0;
    const fitAdds: Array<{ x: [number, number, number]; y: number; w: number }> = [];

    for (const [row, { A, B }] of rows) {
      const price = row * bucket;
      const D = A - B;
      const V = A + B;
      const E = D / (V + EPS);
      sumD += D;
      const g = Math.log1p(V / vbar);
      const R = atr ? (bar.close - price) / atr : null;
      const x: [number, number, number] = [1, E, E * g];
      const Rexp = coef && R != null ? coef[0] * x[0] + coef[1] * x[1] + coef[2] * x[2] : null;
      const U = R != null && Rexp != null ? Math.max(-3, Math.min(3, R - Rexp)) : null;
      const w = Math.min(3, V / vbar);
      const up = U != null ? Math.max(0, U) : 0;
      const dn = U != null ? Math.max(0, -U) : 0;
      const lv: StermLevel = {
        row,
        price,
        A,
        B,
        D,
        V,
        E,
        R,
        Rexp,
        U,
        buyAbs: w * Math.max(E, 0) * dn,
        sellAbs: w * Math.max(-E, 0) * up,
        buyEff: w * Math.max(E, 0) * up,
        sellEff: w * Math.max(-E, 0) * dn,
      };
      levels.push(lv);
      if (U != null) {
        uNum += V * U;
        uDen += V;
      }
      absBuy += lv.buyAbs;
      absSell += lv.sellAbs;
      effBuy += lv.buyEff;
      effSell += lv.sellEff;
      if (R != null) fitAdds.push({ x, y: Math.max(-4, Math.min(4, R)), w: Math.min(3, w) });
    }
    levels.sort((a, b) => a.row - b.row);

    // §6 — decay, invalidate, add.
    const alpha = Math.exp(-cfg.decay);
    const mem = st.memory;
    const breakUp = atr ? bar.close - cfg.invalidateAtr * atr : -Infinity;
    const breakDn = atr ? bar.close + cfg.invalidateAtr * atr : Infinity;
    for (const [row, v] of mem) {
      for (let c = 0; c < MEM_CHANNELS; c++) v[c]! *= alpha;
      const p = row * bucket;
      // Defended-above (buy absorption → resistance) broken by a close above it.
      if (atr && p < breakUp) v[MEM.buyAbs]! *= cfg.invalidateKeep;
      // Defended-below (sell absorption → support) broken by a close below it.
      if (atr && p > breakDn) v[MEM.sellAbs]! *= cfg.invalidateKeep;
      if (v[MEM.visits]! < cfg.pruneBelow) mem.delete(row);
    }
    const closeRow = Math.round(bar.close / bucket);
    const hiRow = Math.round(bar.high / bucket);
    const loRow = Math.round(bar.low / bucket);
    for (const lv of levels) {
      let v = mem.get(lv.row);
      if (!v) {
        v = new Float32Array(MEM_CHANNELS);
        mem.set(lv.row, v);
      }
      v[MEM.buy]! += Math.min(5, lv.A / vbar);
      v[MEM.sell]! += Math.min(5, lv.B / vbar);
      v[MEM.buyAbs]! += lv.buyAbs;
      v[MEM.sellAbs]! += lv.sellAbs;
      v[MEM.buyEff]! += lv.buyEff;
      v[MEM.sellEff]! += lv.sellEff;
      v[MEM.visits]! += 1;
      if (Math.abs(lv.row - closeRow) <= 1) v[MEM.accept]! += 1;
      const extreme = lv.row === hiRow || lv.row === loRow;
      if (extreme && atr && Math.abs(bar.close - lv.price) > 0.5 * atr) v[MEM.reject]! += 1;
    }

    // Learn only after this bar has been scored (no look-ahead into its own R̂).
    st.fit.decayBar();
    for (const a of fitAdds) st.fit.add(a.x, a.y, a.w);
    if (meanV > 0) st.vbar = st.vbar == null ? meanV : 0.9 * st.vbar + 0.1 * meanV;

    return {
      time: bar.time,
      atr,
      levels,
      effort: sumV > 0 ? sumD / (sumV + EPS) : 0,
      response: atr ? (bar.close - bar.open) / atr : null,
      surprise: uDen > 0 ? uNum / uDen : null,
      absBuy,
      absSell,
      effBuy,
      effSell,
      memory: snapshot(mem),
      trend: null,
      provisional,
    };
  }
}

function barSig(b: StermBarInput): string {
  return `${b.time}|${b.close}|${b.high}|${b.low}`;
}

/* ───────────────────────── §9 state transitions ───────────────────────── */

export interface TransitionForecast {
  state: string | null;
  /** Times `state` has been followed by a completed next state. */
  n: number;
  /** Smoothed P(next | state), sorted high → low. */
  dist: Array<{ state: string; p: number }>;
  top: { state: string; p: number } | null;
  /** Marginal (base-rate) most common state so far. */
  base: { state: string; p: number } | null;
  /** Running scoring of earlier top-1 forecasts whose outcome is known. */
  scored: number;
  hitRate: number | null;
  baseHitRate: number | null;
}

/**
 * For each index i, forecast state[i+1] using only transitions j→j+1 with
 * j+1 ≤ i (i.e. known at the close of candle i). A provisional last state is
 * forecast from but never counted.
 */
export function transitionForecasts(
  states: Array<string | null>,
  opts: { smoothing?: number; minObs?: number; provisionalLast?: boolean } = {},
): TransitionForecast[] {
  const smoothing = opts.smoothing ?? 0.5;
  const minObs = opts.minObs ?? 3;
  const lastKnown = opts.provisionalLast ? states.length - 2 : states.length - 1;
  const counts = new Map<string, Map<string, number>>();
  const marginal = new Map<string, number>();
  const vocab = new Set<string>();
  let marginalN = 0;
  let scored = 0;
  let hits = 0;
  let baseHits = 0;
  let prevCall: { top: string | null; base: string | null } | null = null;
  const out: TransitionForecast[] = [];

  for (let i = 0; i < states.length; i++) {
    const s = states[i] ?? null;
    if (i <= lastKnown) {
      if (s) {
        vocab.add(s);
        marginal.set(s, (marginal.get(s) ?? 0) + 1);
        marginalN += 1;
      }
      const prev = i > 0 ? states[i - 1] ?? null : null;
      if (prev && s) {
        const row = counts.get(prev) ?? new Map<string, number>();
        row.set(s, (row.get(s) ?? 0) + 1);
        counts.set(prev, row);
      }
      // Score the forecast made at i−1 now that state i is final.
      if (prevCall?.top && s) {
        scored += 1;
        if (prevCall.top === s) hits += 1;
        if (prevCall.base === s) baseHits += 1;
      }
    }

    let base: { state: string; p: number } | null = null;
    for (const [k, c] of marginal) {
      const p = c / Math.max(1, marginalN);
      if (!base || p > base.p) base = { state: k, p };
    }

    const row = s ? counts.get(s) : undefined;
    let n = 0;
    if (row) for (const c of row.values()) n += c;
    let dist: Array<{ state: string; p: number }> = [];
    if (s && n >= minObs && vocab.size > 0) {
      const denom = n + smoothing * vocab.size;
      dist = [...vocab].map((k) => ({ state: k, p: ((row?.get(k) ?? 0) + smoothing) / denom }));
      dist.sort((a, b) => b.p - a.p);
    }
    const top = dist[0] ?? null;
    prevCall = { top: top?.state ?? null, base: base?.state ?? null };
    out.push({
      state: s,
      n,
      dist,
      top,
      base,
      scored,
      hitRate: scored ? hits / scored : null,
      baseHitRate: scored ? baseHits / scored : null,
    });
  }
  return out;
}
