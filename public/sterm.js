// src/footprint/sterm.ts
var STERM_DEFAULTS = {
  decay: 0.08,
  atrLookback: 14,
  minAtrBars: 3,
  trendWindow: 6,
  fitHalfLife: 150,
  minFitObs: 40,
  invalidateAtr: 0.25,
  invalidateKeep: 0.35,
  pruneBelow: 0.02
};
var MEM = {
  buy: 0,
  sell: 1,
  buyAbs: 2,
  sellAbs: 3,
  buyEff: 4,
  sellEff: 5,
  accept: 6,
  reject: 7,
  visits: 8
};
var MEM_CHANNELS = 9;
var EPS = 1e-9;
function levelIter(levels) {
  return levels instanceof Map ? levels.values() : levels;
}
function alignLevels(bar, bucket) {
  const rows = /* @__PURE__ */ new Map();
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
function stermPriorAtr(bars, index, lookback, minBars) {
  let sum = 0;
  let n = 0;
  for (let i = Math.max(0, index - lookback); i < index; i++) {
    const b = bars[i];
    if (!(b.high >= b.low)) continue;
    const pc = i > 0 ? bars[i - 1].close : NaN;
    const hl = b.high - b.low;
    sum += Number.isFinite(pc) ? Math.max(hl, Math.abs(b.high - pc), Math.abs(b.low - pc)) : hl;
    n += 1;
  }
  if (n < minBars) return null;
  const atr = sum / n;
  return atr > 0 ? atr : null;
}
function slope(ys) {
  const n = ys.length;
  if (n < 2) return 0;
  const mx = (n - 1) / 2;
  let my = 0;
  for (const y of ys) my += y;
  my /= n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - mx) * (ys[i] - my);
    den += (i - mx) ** 2;
  }
  return den > 0 ? num / den : 0;
}
function spatialRatio(num, den, sigmaRows, rows) {
  const out = /* @__PURE__ */ new Map();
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
var OnlineFit = class _OnlineFit {
  constructor(forget) {
    this.forget = forget;
  }
  xtx = new Float64Array(9);
  xty = new Float64Array(3);
  obs = 0;
  decayBar() {
    for (let i = 0; i < 9; i++) this.xtx[i] *= this.forget;
    for (let i = 0; i < 3; i++) this.xty[i] *= this.forget;
  }
  add(x, y, w) {
    for (let i = 0; i < 3; i++) {
      this.xty[i] += w * x[i] * y;
      for (let j = 0; j < 3; j++) this.xtx[i * 3 + j] += w * x[i] * x[j];
    }
    this.obs += 1;
  }
  coef() {
    const a = Array.from(this.xtx);
    const b = Array.from(this.xty);
    const ridge = 1e-3 * (a[0] + a[4] + a[8] + 1);
    a[0] += ridge;
    a[4] += ridge;
    a[8] += ridge;
    const m = [
      [a[0], a[1], a[2], b[0]],
      [a[3], a[4], a[5], b[1]],
      [a[6], a[7], a[8], b[2]]
    ];
    for (let c = 0; c < 3; c++) {
      let p = c;
      for (let r = c + 1; r < 3; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
      if (Math.abs(m[p][c]) < 1e-12) return null;
      [m[c], m[p]] = [m[p], m[c]];
      for (let r = 0; r < 3; r++) {
        if (r === c) continue;
        const f = m[r][c] / m[c][c];
        for (let k = c; k < 4; k++) m[r][k] -= f * m[c][k];
      }
    }
    return [m[0][3] / m[0][0], m[1][3] / m[1][1], m[2][3] / m[2][2]];
  }
  clone() {
    const f = new _OnlineFit(this.forget);
    f.xtx.set(this.xtx);
    f.xty.set(this.xty);
    f.obs = this.obs;
    return f;
  }
};
function cloneState(s) {
  const memory = /* @__PURE__ */ new Map();
  for (const [r, v] of s.memory) memory.set(r, v.slice());
  return { memory, fit: s.fit.clone(), vbar: s.vbar };
}
function snapshot(memory) {
  const out = /* @__PURE__ */ new Map();
  for (const [r, v] of memory) out.set(r, v.slice());
  return out;
}
function computeTrend(rows, end, window) {
  const seq = rows.slice(Math.max(0, end - window + 1), end + 1).filter((b) => b.response != null);
  const n = seq.length;
  if (n < Math.min(4, window)) return null;
  const e = seq.map((b) => b.effort);
  const r = seq.map((b) => b.response);
  const meanEffort = e.reduce((s, v) => s + v, 0) / n;
  const dir = meanEffort >= 0.05 ? 1 : meanEffort <= -0.05 ? -1 : 0;
  const d = dir === 0 ? 1 : dir;
  const effortSlope = slope(e.map((v) => v * d));
  const responseSlope = slope(r);
  const effSlope = slope(r.map((v) => v * d));
  const us = seq.map((b) => b.surprise);
  const surpriseSlope = us.every((u) => u != null) ? slope(us) : null;
  const h = Math.floor(n / 2);
  const effortAccel = slope(e.slice(h).map((v) => v * d)) - slope(e.slice(0, n - h).map((v) => v * d));
  const responseAccel = slope(r.slice(h)) - slope(r.slice(0, n - h));
  const tau = 0.05;
  const divergence = dir !== 0 && effortSlope > 0.02 && effSlope < -tau;
  const buyAbsBars = seq.filter((b) => b.absBuy > b.effBuy && b.absBuy > 0.05).length;
  const sellAbsBars = seq.filter((b) => b.absSell > b.effSell && b.absSell > 0.05).length;
  let label;
  let tone;
  if (dir === 0) {
    label = "BALANCED";
    tone = "neutral";
  } else {
    const side = dir > 0 ? "BUY" : "SELL";
    if (effSlope > tau) {
      label = `${side} EFF \u2191`;
      tone = dir > 0 ? "bull" : "bear";
    } else if (effSlope < -tau) {
      label = `${side} EFF \u2193`;
      tone = "warn";
    } else {
      label = `${side} EFF \u2192`;
      tone = "neutral";
    }
    if (divergence) label += " DIV";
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
    tone
  };
}
var StermEngine = class {
  cfg;
  bucket = NaN;
  committed = [];
  sig = [];
  state;
  constructor(cfg = {}) {
    this.cfg = { ...STERM_DEFAULTS, ...cfg };
    this.state = this.freshState();
  }
  freshState() {
    const forget = Math.pow(0.5, 1 / Math.max(1, this.cfg.fitHalfLife));
    return { memory: /* @__PURE__ */ new Map(), fit: new OnlineFit(forget), vbar: null };
  }
  reset(bucket) {
    this.bucket = bucket;
    this.committed = [];
    this.sig = [];
    this.state = this.freshState();
  }
  /** Results aligned 1:1 with `bars` (sorted ascending by time). */
  compute(bars, bucket, opts = {}) {
    if (!(bucket > 0) || bars.length === 0) return [];
    const provisional = !!opts.provisionalLast;
    const closedCount = provisional ? bars.length - 1 : bars.length;
    let valid = bucket === this.bucket && this.committed.length <= closedCount;
    for (let i = 0; valid && i < this.committed.length; i++) {
      if (this.sig[i] !== barSig(bars[i])) valid = false;
    }
    if (!valid) this.reset(bucket);
    for (let i = this.committed.length; i < closedCount; i++) {
      const row = this.step(bars, i, this.state, false);
      this.committed.push(row);
      this.sig.push(barSig(bars[i]));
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
  step(bars, i, st, provisional) {
    const cfg = this.cfg;
    const bar = bars[i];
    const bucket = this.bucket;
    const atr = stermPriorAtr(bars, i, cfg.atrLookback, cfg.minAtrBars);
    const rows = alignLevels(bar, bucket);
    let sumV = 0;
    for (const { A, B } of rows.values()) sumV += A + B;
    const meanV = rows.size ? sumV / rows.size : 0;
    const vbar = st.vbar ?? (meanV || 1);
    const coef = st.fit.obs >= cfg.minFitObs ? st.fit.coef() : null;
    const levels = [];
    let sumD = 0;
    let uNum = 0;
    let uDen = 0;
    let absBuy = 0;
    let absSell = 0;
    let effBuy = 0;
    let effSell = 0;
    const fitAdds = [];
    for (const [row, { A, B }] of rows) {
      const price = row * bucket;
      const D = A - B;
      const V = A + B;
      const E = D / (V + EPS);
      sumD += D;
      const g = Math.log1p(V / vbar);
      const R = atr ? (bar.close - price) / atr : null;
      const x = [1, E, E * g];
      const Rexp = coef && R != null ? coef[0] * x[0] + coef[1] * x[1] + coef[2] * x[2] : null;
      const U = R != null && Rexp != null ? Math.max(-3, Math.min(3, R - Rexp)) : null;
      const w = Math.min(3, V / vbar);
      const up = U != null ? Math.max(0, U) : 0;
      const dn = U != null ? Math.max(0, -U) : 0;
      const lv = {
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
        sellEff: w * Math.max(-E, 0) * dn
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
    const alpha = Math.exp(-cfg.decay);
    const mem = st.memory;
    const breakUp = atr ? bar.close - cfg.invalidateAtr * atr : -Infinity;
    const breakDn = atr ? bar.close + cfg.invalidateAtr * atr : Infinity;
    for (const [row, v] of mem) {
      for (let c = 0; c < MEM_CHANNELS; c++) v[c] *= alpha;
      const p = row * bucket;
      if (atr && p < breakUp) v[MEM.buyAbs] *= cfg.invalidateKeep;
      if (atr && p > breakDn) v[MEM.sellAbs] *= cfg.invalidateKeep;
      if (v[MEM.visits] < cfg.pruneBelow) mem.delete(row);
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
      v[MEM.buy] += Math.min(5, lv.A / vbar);
      v[MEM.sell] += Math.min(5, lv.B / vbar);
      v[MEM.buyAbs] += lv.buyAbs;
      v[MEM.sellAbs] += lv.sellAbs;
      v[MEM.buyEff] += lv.buyEff;
      v[MEM.sellEff] += lv.sellEff;
      v[MEM.visits] += 1;
      if (Math.abs(lv.row - closeRow) <= 1) v[MEM.accept] += 1;
      const extreme = lv.row === hiRow || lv.row === loRow;
      if (extreme && atr && Math.abs(bar.close - lv.price) > 0.5 * atr) v[MEM.reject] += 1;
    }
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
      provisional
    };
  }
};
function barSig(b) {
  return `${b.time}|${b.close}|${b.high}|${b.low}`;
}
function transitionForecasts(states, opts = {}) {
  const smoothing = opts.smoothing ?? 0.5;
  const minObs = opts.minObs ?? 3;
  const lastKnown = opts.provisionalLast ? states.length - 2 : states.length - 1;
  const counts = /* @__PURE__ */ new Map();
  const marginal = /* @__PURE__ */ new Map();
  const vocab = /* @__PURE__ */ new Set();
  let marginalN = 0;
  let scored = 0;
  let hits = 0;
  let baseHits = 0;
  let prevCall = null;
  const out = [];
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
        const row2 = counts.get(prev) ?? /* @__PURE__ */ new Map();
        row2.set(s, (row2.get(s) ?? 0) + 1);
        counts.set(prev, row2);
      }
      if (prevCall?.top && s) {
        scored += 1;
        if (prevCall.top === s) hits += 1;
        if (prevCall.base === s) baseHits += 1;
      }
    }
    let base = null;
    for (const [k, c] of marginal) {
      const p = c / Math.max(1, marginalN);
      if (!base || p > base.p) base = { state: k, p };
    }
    const row = s ? counts.get(s) : void 0;
    let n = 0;
    if (row) for (const c of row.values()) n += c;
    let dist = [];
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
      baseHitRate: scored ? baseHits / scored : null
    });
  }
  return out;
}
export {
  MEM,
  MEM_CHANNELS,
  STERM_DEFAULTS,
  StermEngine,
  alignLevels,
  computeTrend,
  slope,
  spatialRatio,
  stermPriorAtr,
  transitionForecasts
};
