// src/footprint/delta-progress.ts
var DEFAULT_DELTA_PROGRESS_CONFIG = {
  deltaLookback: 50,
  minHistory: 20,
  extremePercentile: 95,
  strongPercentile: 80,
  weakPercentile: 20,
  flatRatioPct: 2,
  minEffortRatioPct: 15,
  atrLookback: 14,
  minAtrBars: 5,
  lowProgressAtr: 0.1,
  highProgressAtr: 0.3,
  effortResponseProgressFloor: 0.01,
  responseEffortDeltaFloor: 1,
  effortResponseHighPercentile: 80,
  effortResponseLowPercentile: 20
};
function trueRange(high, low, prevClose) {
  if (![high, low].every((n) => Number.isFinite(n)) || high < low) return null;
  const hl = high - low;
  if (prevClose == null || !Number.isFinite(prevClose)) return hl;
  return Math.max(hl, Math.abs(high - prevClose), Math.abs(low - prevClose));
}
function priorAtr(bars, index, lookback = DEFAULT_DELTA_PROGRESS_CONFIG.atrLookback, minBars = DEFAULT_DELTA_PROGRESS_CONFIG.minAtrBars) {
  if (index < 1) return null;
  const start = Math.max(1, index - lookback);
  let sum = 0;
  let n = 0;
  for (let i = start; i < index; i++) {
    const prevClose = bars[i - 1]?.close;
    const tr = trueRange(bars[i].high, bars[i].low, prevClose ?? null);
    if (tr == null || !Number.isFinite(tr)) continue;
    sum += tr;
    n += 1;
  }
  if (n < minBars) return null;
  const atr = sum / n;
  if (!(atr > 0) || !Number.isFinite(atr)) return null;
  return atr;
}

// src/footprint/tick-size.ts
function tickSize(price) {
  if (price >= 1e4) return 10;
  if (price >= 1e3) return 1;
  if (price >= 100) return 0.5;
  if (price >= 10) return 0.1;
  if (price >= 1) return 0.01;
  return 1e-3;
}

// src/footprint/disagreement.ts
var DISAGREEMENT_DEFAULTS = {
  boxSize: null,
  tickSize: null,
  minVolume: 0,
  minVolumeShare: 0.03,
  minImbalance: 0.25,
  minResponseTicks: 2,
  distanceScale: 8,
  minStrength: 4e-3,
  strengthFullScale: 0.05,
  windows: [3, 5, 10],
  trendEpsilon: 0.02,
  persistenceMinRatio: 0.15,
  polarityMinBalance: 0.1,
  zoneTicks: 1
};
function finite(n) {
  return typeof n === "number" && Number.isFinite(n);
}
function clean(n) {
  return Number(n.toFixed(10));
}
function positive(n) {
  return finite(n) && n > 0;
}
function resolveDisagreementConfig(config = {}) {
  const out = { ...DISAGREEMENT_DEFAULTS };
  for (const [k, v] of Object.entries(config)) {
    if (v !== void 0) out[k] = v;
  }
  if (!positive(out.distanceScale)) throw new RangeError("distanceScale must be a strictly positive number");
  if (!positive(out.strengthFullScale)) throw new RangeError("strengthFullScale must be a strictly positive number");
  if (out.boxSize != null && !positive(out.boxSize)) throw new RangeError("boxSize must be positive or null");
  if (out.tickSize != null && !positive(out.tickSize)) throw new RangeError("tickSize must be positive or null");
  if (!positive(out.zoneTicks)) throw new RangeError("zoneTicks must be a strictly positive number");
  for (const key of ["minVolume", "minVolumeShare", "minImbalance", "minResponseTicks", "minStrength", "trendEpsilon", "persistenceMinRatio", "polarityMinBalance"]) {
    if (!finite(out[key]) || out[key] < 0) throw new RangeError(`${key} must be a finite number \u2265 0`);
  }
  const windows = [...new Set((out.windows ?? []).map((w) => Math.round(w)))].filter((w) => w >= 2).sort((a, b) => a - b);
  out.windows = windows;
  return out;
}
function levelList(levels) {
  if (!levels) return [];
  if (levels instanceof Map) return [...levels.values()];
  return [...levels];
}
function closePosition(close, low, high) {
  if (close > high) return "ABOVE";
  if (close < low) return "BELOW";
  return "INSIDE";
}
function responseTicks(close, low, high, tick) {
  const pos = closePosition(close, low, high);
  if (pos === "ABOVE") return clean((close - high) / tick);
  if (pos === "BELOW") return clean((close - low) / tick);
  return 0;
}
function classifyBox(delta, position) {
  if (delta === 0) return "BALANCED";
  if (position === "INSIDE") return "UNRESOLVED";
  if (delta > 0) return position === "ABOVE" ? "BUY_AGREEMENT" : "BUY_DISAGREEMENT";
  return position === "BELOW" ? "SELL_AGREEMENT" : "SELL_DISAGREEMENT";
}
function classifyDisagreementBoxes(levels, candle, config = {}) {
  const cfg = resolveDisagreementConfig(config);
  const close = candle.close;
  const raw = levelList(levels);
  if (!finite(close)) return { boxes: [], skipped: raw.length, totalVolume: 0 };
  const prepared = [];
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
    const size = cfg.boxSize ?? tickSize(Math.abs(price));
    const low = finite(lv.low) ? lv.low : clean(price - size / 2);
    const high = finite(lv.high) ? lv.high : clean(price + size / 2);
    if (!(low <= high)) {
      skipped++;
      continue;
    }
    const tick = cfg.tickSize ?? (high > low ? clean(high - low) : tickSize(Math.abs(price)));
    prepared.push({ lv, low, high, tick, a, b, v });
    totalVolume += v;
  }
  const boxes = prepared.sort((x, y) => y.lv.price - x.lv.price).map(({ lv, low, high, tick, a, b, v }) => {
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
      response: responseDistance >= cfg.minResponseTicks
    };
    const significant = passes.volume && passes.volumeShare && passes.imbalance && passes.response;
    const isDis = classification === "BUY_DISAGREEMENT" || classification === "SELL_DISAGREEMENT";
    const marker = significant && isDis && strength >= cfg.minStrength ? classification === "BUY_DISAGREEMENT" ? "BD" : "SD" : null;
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
      intensity: Math.min(strength / cfg.strengthFullScale, 1)
    };
  });
  return { boxes, skipped, totalVolume };
}

// src/footprint/market-context.ts
var MARKET_CONTEXT_DEFAULTS = {
  atrLookback: 14,
  minAtrBars: 5,
  expansionBodyAtr: 1,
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
  disagreement: {}
};
var ACTIVE = ["EMERGING", "PERSISTENT", "STRENGTHENING"];
function classifyContextState(r, validWindowCandles, prev, persistenceMin) {
  if (validWindowCandles < r.window || r.evaluable < 3) return "INSUFFICIENT_DATA";
  const prevActive = !!prev && ACTIVE.includes(prev.state);
  if (r.contradicting > r.matching) return prevActive ? "REVERSING" : "NONE";
  if (r.contradicting > 0) {
    if (r.matching * 2 >= r.evaluable) return "CONFLICTING";
    return prevActive ? "WEAKENING" : "NONE";
  }
  const full = r.matching === r.evaluable && r.contradicting === 0;
  if (full) {
    if (r.matchingCandles <= 1) return "ISOLATED";
    const p = r.persistence ?? 0;
    if (p >= persistenceMin) {
      const score = p * r.window + r.run;
      const prevScore = prev ? (prev.persistence ?? 0) * r.window + prev.run : -Infinity;
      return prevActive && score > prevScore ? "STRENGTHENING" : "PERSISTENT";
    }
    return "EMERGING";
  }
  return prevActive ? "WEAKENING" : "NONE";
}

// src/footprint/agreement-migration.ts
var BOX_STATES = ["BA", "SA", "BD", "SD", "UB", "US", "BAL"];
var CENTER_STATES = ["BA", "SA", "BD", "SD", "UB", "US"];
var MIGRATING_STATES = ["BA", "SA", "BD", "SD"];
function boxState(delta, close, low, high) {
  if (delta === 0) return "BAL";
  const inside = close >= low && close <= high;
  if (delta > 0) return inside ? "UB" : close > high ? "BA" : "BD";
  return inside ? "US" : close < low ? "SA" : "SD";
}
var AGREEMENT_DEFAULTS = {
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
  disagreement: {}
};
function finite2(n) {
  return typeof n === "number" && Number.isFinite(n);
}
function clean2(n) {
  return Number(n.toFixed(10));
}
function resolveAgreementConfig(config = {}) {
  const out = { ...AGREEMENT_DEFAULTS };
  for (const [k, v] of Object.entries(config)) if (v !== void 0) out[k] = v;
  for (const key of [
    "presenceMin",
    "stationaryTicks",
    "overlapMin",
    "toleranceTicks",
    "transitionMinEffortShare",
    "transitionMinVolume",
    "slopeEpsTicks",
    "slopeEpsRatio",
    "slopeEpsAtr",
    "disagreementLimit",
    "unresolvedHigh",
    "persistenceMin"
  ]) {
    if (!finite2(out[key]) || out[key] < 0) throw new RangeError(`${key} must be a finite number \u2265 0`);
  }
  if (!(out.overlapMin <= 1)) throw new RangeError("overlapMin must be \u2264 1");
  for (const key of ["atrLookback", "minAtrBars", "unresolvedExpiry"]) {
    if (!finite2(out[key]) || out[key] < 1) throw new RangeError(`${key} must be \u2265 1`);
  }
  out.windows = [...new Set((out.windows ?? []).map((w) => Math.round(w)))].filter((w) => w >= 2).sort((a, b) => a - b);
  if (!out.windows.includes(out.primaryWindow)) out.primaryWindow = out.windows[Math.floor(out.windows.length / 2)] ?? 3;
  resolveDisagreementConfig(out.disagreement);
  return out;
}
var MEANINGFUL_TRANSITIONS = ["SD\u2192BA", "BD\u2192SA", "BA\u2192BA", "SA\u2192SA", "BA\u2192BD", "SA\u2192SD", "BD\u2192BD", "SD\u2192SD"];
var CHART_TRANSITIONS = ["SD\u2192BA", "BD\u2192SA", "BA\u2192BD", "SA\u2192SD"];
var AGREEMENT_PATTERN_IDS = ["A", "B", "C", "D", "E", "F", "G"];
var zeroStates = () => ({ BA: 0, SA: 0, BD: 0, SD: 0, UB: 0, US: 0, BAL: 0 });
function stateBoxes(bar, disConfig) {
  const { boxes, skipped, totalVolume } = classifyDisagreementBoxes(bar.levels, bar, disConfig);
  return {
    boxes: boxes.map((b) => ({
      price: b.price,
      low: b.low,
      high: b.high,
      ask: b.ask,
      bid: b.bid,
      volume: b.volume,
      delta: b.delta,
      effort: b.effort,
      state: boxState(b.delta, bar.close, b.low, b.high)
    })),
    skipped,
    totalVolume
  };
}
function stateStrength(boxes) {
  const strength = zeroStates();
  let totalEffort = 0;
  const num = { BA: 0, SA: 0, BD: 0, SD: 0, UB: 0, US: 0 };
  let candleDelta2 = 0;
  for (const b of boxes) {
    const abs = Math.abs(b.delta);
    strength[b.state] += abs;
    totalEffort += abs;
    candleDelta2 += b.delta;
    if (b.state !== "BAL") num[b.state] += b.price * abs;
  }
  const ratio = {};
  for (const s of BOX_STATES) ratio[s] = totalEffort > 0 ? strength[s] / totalEffort : null;
  const centers = {};
  for (const s of CENTER_STATES) centers[s] = strength[s] > 0 ? clean2(num[s] / strength[s]) : null;
  const bal = (a, b) => ratio[a] == null || ratio[b] == null ? null : ratio[a] - ratio[b];
  return {
    strength,
    ratio,
    totalEffort,
    candleDelta: candleDelta2,
    centers,
    agreementBalance: bal("BA", "SA"),
    disagreementBalance: bal("SD", "BD"),
    unresolvedBalance: bal("UB", "US")
  };
}
function present(c, s, cfg) {
  return !!c && c.centers[s] != null && (c.ratio[s] ?? 0) >= cfg.presenceMin;
}
function stateMigration(cur, prev, s, cfg) {
  const now = present(cur, s, cfg);
  const before = present(prev, s, cfg);
  let lastDir = null;
  if (prev) {
    const pm = prev.migration[s];
    lastDir = pm.kind === "UP" || pm.kind === "DOWN" ? pm.kind : null;
  }
  if (!now && !before) return { raw: null, ticks: null, atr: null, kind: "ABSENT", directionChange: false };
  if (now && !before) return { raw: null, ticks: null, atr: null, kind: prev ? "EMERGING" : "ABSENT", directionChange: false };
  if (!now && before) return { raw: null, ticks: null, atr: null, kind: "DISAPPEARING", directionChange: false };
  const raw = clean2(cur.centers[s] - prev.centers[s]);
  const ticks = raw / cur.tick;
  const kind = Math.abs(ticks) <= cfg.stationaryTicks ? "STATIONARY" : raw > 0 ? "UP" : "DOWN";
  return {
    raw,
    ticks,
    atr: cur.atr == null ? null : raw / cur.atr,
    kind,
    directionChange: (kind === "UP" || kind === "DOWN") && lastDir != null && kind !== lastDir
  };
}
function slope(values) {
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
function mean(xs) {
  const v = xs.filter(finite2);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}
var perState = (f) => ({ BA: f("BA"), SA: f("SA"), BD: f("BD"), SD: f("SD") });
function migrationWindowStats(win, cfg) {
  const tick = win[win.length - 1].tick;
  return {
    size: win.length,
    velocity: perState((s) => mean(win.map((c) => c.migration[s].ticks))),
    acceleration: perState((s) => {
      const m = win.map((c) => c.migration[s].ticks).filter(finite2);
      return m.length >= 2 ? m[m.length - 1] - m[m.length - 2] : null;
    }),
    centreSlope: perState((s) => slope(win.map((c) => present(c, s, cfg) ? c.centers[s] / tick : null))),
    persistence: perState((s) => {
      const m = win.map((c) => c.migration[s].ticks).filter(finite2).filter((x) => x !== 0);
      if (!m.length) return null;
      const sign = Math.sign(m.reduce((a, b) => a + b, 0));
      return sign === 0 ? 0 : m.filter((x) => Math.sign(x) === sign).length / m.length;
    }),
    direction: perState((s) => {
      const sl = slope(win.map((c) => present(c, s, cfg) ? c.centers[s] / tick : null));
      if (sl == null) return null;
      return sl > cfg.slopeEpsTicks ? "UP" : sl < -cfg.slopeEpsTicks ? "DOWN" : "FLAT";
    }),
    strengthSlope: perState((s) => slope(win.map((c) => c.ratio[s]))),
    presentCount: perState((s) => win.filter((c) => present(c, s, cfg)).length)
  };
}
function overlapShare(a, b) {
  const lo = Math.max(a.low, b.low);
  const hi = Math.min(a.high, b.high);
  const shorter = Math.min(a.high - a.low, b.high - b.low);
  if (hi <= lo) return 0;
  return shorter > 0 ? Math.min(1, (hi - lo) / shorter) : 1;
}
function boxTransitions(cur, prev, cfg) {
  if (!prev) return { transitions: [], newTerritory: [] };
  const transitions = [];
  const newTerritory = [];
  const tol = cfg.toleranceTicks * cur.tick;
  for (const b of cur.boxes) {
    let best = null;
    let bestOv = -1;
    let bestDist = Infinity;
    for (const p of prev.boxes) {
      const ov = overlapShare(b, p);
      if (ov >= cfg.overlapMin) {
        if (ov > bestOv || ov === bestOv && Math.abs(p.price - b.price) < bestDist) {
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
    const prevT = prev.transitions.find((t) => t.low === best.low && t.high === best.high);
    const consecutive = best.state === b.state ? (prevT && prevT.state === best.state ? prevT.consecutive : 1) + 1 : 1;
    const label = `${best.state}\u2192${b.state}`;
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
      closeChange: clean2(cur.close - prev.close),
      consecutive,
      samePrice: best.low === b.low && best.high === b.high,
      meaningful: MEANINGFUL_TRANSITIONS.includes(label) && share >= cfg.transitionMinEffortShare && b.volume >= cfg.transitionMinVolume
    });
  }
  return { transitions, newTerritory };
}
function resolvePending(pending, close, time, expiry) {
  const stillPending = [];
  const resolutions = [];
  for (const p of pending) {
    const elapsed = p.elapsed + 1;
    let resolution = null;
    if (close > p.high) resolution = p.direction > 0 ? "DELAYED_BA" : "DELAYED_SD";
    else if (close < p.low) resolution = p.direction > 0 ? "DELAYED_BD" : "DELAYED_SA";
    else if (elapsed >= expiry) resolution = "EXPIRED";
    if (resolution) resolutions.push({ ...p, elapsed, resolution, resolvedTime: time });
    else stillPending.push({ ...p, elapsed });
  }
  return { stillPending, resolutions };
}
var EMPTY_STATS = () => ({
  created: 0,
  resolved: 0,
  expired: 0,
  pending: 0,
  resolutionRate: null,
  avgResolutionCandles: null,
  delayedAgreementEffort: 0,
  delayedDisagreementEffort: 0,
  pendingEffort: 0,
  delayedBA: 0,
  delayedBD: 0,
  delayedSA: 0,
  delayedSD: 0
});
function nextStats(prev, created, resolutions, pending, sumElapsed) {
  const s = { ...prev };
  s.created += created;
  for (const r of resolutions) {
    if (r.resolution === "EXPIRED") {
      s.expired++;
      continue;
    }
    s.resolved++;
    const abs = Math.abs(r.delta);
    if (r.resolution === "DELAYED_BA" || r.resolution === "DELAYED_SA") s.delayedAgreementEffort += abs;
    else s.delayedDisagreementEffort += abs;
    if (r.resolution === "DELAYED_BA") s.delayedBA++;
    if (r.resolution === "DELAYED_BD") s.delayedBD++;
    if (r.resolution === "DELAYED_SA") s.delayedSA++;
    if (r.resolution === "DELAYED_SD") s.delayedSD++;
  }
  s.pending = pending.length;
  s.pendingEffort = pending.reduce((a, p) => a + Math.abs(p.delta), 0);
  const closed = s.resolved + s.expired;
  s.resolutionRate = closed > 0 ? s.resolved / closed : null;
  s.avgResolutionCandles = s.resolved > 0 ? sumElapsed / s.resolved : null;
  return s;
}
var AGREEMENT_PATTERN_NAMES = {
  A: { name: "Bullish continuation", short: "BULL CONT" },
  B: { name: "Bearish continuation", short: "BEAR CONT" },
  C: { name: "Bullish reversal candidate", short: "BULL REV?" },
  D: { name: "Bearish reversal candidate", short: "BEAR REV?" },
  E: { name: "Buying weakness", short: "BUY WEAK" },
  F: { name: "Selling weakness", short: "SELL WEAK" },
  G: { name: "Uncertain market", short: "UNCERTAIN" }
};
function cond(id, text, status, value) {
  return { id, text, status, value: value == null || !Number.isFinite(value) ? null : value };
}
function slopeCond(id, text, s, eps, want) {
  if (s == null) return cond(id, text, "NA", null);
  if (want * s > eps) return cond(id, text, "MATCH", s);
  if (want * s < -eps) return cond(id, text, "CONTRA", s);
  return cond(id, text, "NEUTRAL", s);
}
function closeAtr(win) {
  return win.map((c) => c.atr == null ? null : c.close / c.atr);
}
function structural(win) {
  return win.map((c, k) => k === 0 || c.atr == null ? null : (c.close - win[k - 1].close) / c.atr);
}
function agreementConditions(id, { win, cfg, resolutions }) {
  const last = win[win.length - 1];
  const tick = last.tick;
  const earlier = win.slice(0, -1);
  switch (id) {
    case "A":
    case "B": {
      const bull = id === "A";
      const ag = bull ? "BA" : "SA";
      const dis = bull ? "BD" : "SD";
      const dir = bull ? 1 : -1;
      const centre = slope(win.map((c) => present(c, ag, cfg) ? c.centers[ag] / tick : null));
      const str = slope(win.map((c) => c.ratio[ag]));
      const strMean = mean(win.map((c) => c.ratio[ag]));
      let strength;
      const sText = `${ag} strength persists or increases`;
      if (str == null || strMean == null) strength = cond("strength", sText, "NA", null);
      else if (strMean >= cfg.presenceMin && str >= -cfg.slopeEpsRatio) strength = cond("strength", sText, "MATCH", str);
      else if (str < -cfg.slopeEpsRatio || strMean < cfg.presenceMin) strength = cond("strength", sText, "CONTRA", str);
      else strength = cond("strength", sText, "NEUTRAL", str);
      const disMean = mean(win.map((c) => c.ratio[dis]));
      const res = resolutions.filter((r) => r.direction === dir && r.resolution !== "EXPIRED");
      const good = res.filter((r) => r.resolution === (bull ? "DELAYED_BA" : "DELAYED_SA")).length;
      const bad = res.length - good;
      return [
        slopeCond("migration", `${ag} centre migrates ${bull ? "up" : "down"}`, centre, cfg.slopeEpsTicks, dir),
        strength,
        slopeCond("territory", `closes establish ${bull ? "higher" : "lower"} territory`, slope(closeAtr(win)), cfg.slopeEpsAtr, dir),
        disMean == null ? cond("disagreement", `${dis} limited`, "NA", null) : cond("disagreement", `${dis} limited`, disMean <= cfg.disagreementLimit ? "MATCH" : "CONTRA", disMean),
        res.length === 0 ? cond("unresolved", `unresolved ${bull ? "buying" : "selling"} resolves ${bull ? "up" : "down"}`, "NA", null) : cond("unresolved", `unresolved ${bull ? "buying" : "selling"} resolves ${bull ? "up" : "down"}`, good > bad ? "MATCH" : good < bad ? "CONTRA" : "NEUTRAL", good - bad)
      ];
    }
    case "C":
    case "D": {
      const bull = id === "C";
      const dis = bull ? "SD" : "BD";
      const ag = bull ? "BA" : "SA";
      const hi = Math.max(...win.map((c) => c.high));
      const lo = Math.min(...win.map((c) => c.low));
      const mid = (hi + lo) / 2;
      const k = earlier.findIndex((c) => present(c, dis, cfg) && (bull ? c.centers[dis] <= mid : c.centers[dis] >= mid));
      const zoneText = `${dis} develops in ${bull ? "lower" : "upper"} price zones`;
      if (k < 0) {
        return [
          cond("zone", zoneText, "NEUTRAL", null),
          cond("overlap", `${ag} appears at overlapping zones`, "NA", null),
          cond("progress", `${bull ? "downward" : "upward"} progress deteriorates`, "NA", null),
          cond("follow", `closes subsequently move ${bull ? "higher" : "lower"}`, "NA", null)
        ];
      }
      const src = win[k];
      const zone = src.boxes.filter((b) => b.state === dis);
      const later = win.slice(k + 1);
      const overlapHit = later.some((c) => c.transitions.some((t) => t.label === `${dis}\u2192${ag}`) || c.boxes.some((b) => b.state === ag && zone.some((z) => overlapShare(b, z) >= cfg.overlapMin)));
      const s = structural(win);
      const h = Math.max(1, Math.floor(win.length / 2));
      const first = mean(s.slice(0, h));
      const second = mean(s.slice(h));
      let progress;
      const pText = `${bull ? "downward" : "upward"} progress deteriorates`;
      if (first == null || second == null) progress = cond("progress", pText, "NA", null);
      else {
        const d = bull ? second - first : first - second;
        const wasMoving = bull ? first < 0 : first > 0;
        progress = cond("progress", pText, wasMoving && d > cfg.slopeEpsAtr ? "MATCH" : d < -cfg.slopeEpsAtr ? "CONTRA" : "NEUTRAL", d);
      }
      const follow = last.close - src.close;
      return [
        cond("zone", zoneText, "MATCH", src.centers[dis]),
        cond("overlap", `${ag} appears at overlapping zones`, overlapHit ? "MATCH" : "NEUTRAL", overlapHit ? 1 : 0),
        progress,
        cond("follow", `closes subsequently move ${bull ? "higher" : "lower"}`, (bull ? follow > 0 : follow < 0) ? "MATCH" : follow === 0 ? "NEUTRAL" : "CONTRA", follow)
      ];
    }
    case "E":
    case "F": {
      const buy = id === "E";
      const ag = buy ? "BA" : "SA";
      const dis = buy ? "BD" : "SD";
      const dir = buy ? 1 : -1;
      const m = win.map((c) => c.migration[ag].ticks);
      const h = Math.max(1, Math.floor(win.length / 2));
      const m1 = mean(m.slice(0, h));
      const m2 = mean(m.slice(h));
      let slows;
      const sText = `${ag} migration slows or stops`;
      if (m1 == null || m2 == null) slows = cond("slows", sText, "NA", null);
      else if (dir * m1 > cfg.slopeEpsTicks && dir * m2 <= dir * m1 / 2) slows = cond("slows", sText, "MATCH", m2 - m1);
      else if (dir * m2 > dir * m1 + cfg.slopeEpsTicks) slows = cond("slows", sText, "CONTRA", m2 - m1);
      else slows = cond("slows", sText, "NEUTRAL", m2 - m1);
      const deltaMean = mean(win.map((c) => c.candleDelta));
      const closes = win.map((c) => c.close);
      const ext = buy ? Math.max(...closes) : Math.min(...closes);
      const lastIsExt = last.close === ext;
      return [
        slows,
        slopeCond("disagreement", `${dis} increases`, slope(win.map((c) => c.ratio[dis])), cfg.slopeEpsRatio, 1),
        deltaMean == null ? cond("effort", `aggressive ${buy ? "buying" : "selling"} remains significant`, "NA", null) : cond("effort", `aggressive ${buy ? "buying" : "selling"} remains significant`, dir * deltaMean > 0 ? "MATCH" : "CONTRA", deltaMean),
        cond("territory", `price fails to hold ${buy ? "higher" : "lower"} territory`, lastIsExt ? "CONTRA" : "MATCH", last.close - ext)
      ];
    }
    case "G": {
      const un = mean(win.map((c) => c.ratio.UB == null ? null : c.ratio.UB + (c.ratio.US ?? 0)));
      const ab = win.map((c) => c.agreementBalance).filter(finite2).filter((x) => x !== 0);
      let flips = 0;
      for (let k = 1; k < ab.length; k++) if (Math.sign(ab[k]) !== Math.sign(ab[k - 1])) flips++;
      const ch = win.slice(1).map((c, k) => Math.sign(c.close - win[k].close)).filter((x) => x !== 0);
      const sum = Math.sign(ch.reduce((a, b) => a + b, 0));
      const pers = ch.length ? ch.filter((x) => x === sum && sum !== 0).length / ch.length : null;
      const confirmed = win.filter((c) => present(c, "BA", cfg) || present(c, "SA", cfg)).length / win.length;
      return [
        un == null ? cond("unresolved", "significant unresolved activity", "NA", null) : cond("unresolved", "significant unresolved activity", un >= cfg.unresolvedHigh ? "MATCH" : un <= cfg.unresolvedHigh / 2 ? "CONTRA" : "NEUTRAL", un),
        ab.length < 2 ? cond("conflict", "conflicting agreement migration", "NA", null) : cond("conflict", "conflicting agreement migration", flips >= 2 ? "MATCH" : flips === 0 ? "CONTRA" : "NEUTRAL", flips),
        pers == null ? cond("persistence", "weak directional persistence", "NA", null) : cond("persistence", "weak directional persistence", pers < cfg.persistenceMin ? "MATCH" : "CONTRA", pers),
        cond("confirmed", "insufficient confirmed agreement", confirmed < 0.5 ? "MATCH" : "NEUTRAL", confirmed)
      ];
    }
    default:
      return [];
  }
}
function candleMatch(id, c, prev, cfg) {
  if (!prev) return null;
  switch (id) {
    case "A":
      return c.migration.BA.kind === "UP" && c.close > prev.close;
    case "B":
      return c.migration.SA.kind === "DOWN" && c.close < prev.close;
    case "C":
      return c.transitions.some((t) => t.label === "SD\u2192BA");
    case "D":
      return c.transitions.some((t) => t.label === "BD\u2192SA");
    case "E":
      return c.ratio.BD == null ? null : (c.ratio.BD ?? 0) > (prev.ratio.BD ?? 0) && c.candleDelta > 0;
    case "F":
      return c.ratio.SD == null ? null : (c.ratio.SD ?? 0) > (prev.ratio.SD ?? 0) && c.candleDelta < 0;
    case "G":
      return c.ratio.UB == null ? null : (c.ratio.UB ?? 0) + (c.ratio.US ?? 0) >= cfg.unresolvedHigh;
    default:
      return null;
  }
}
function agreementPatterns(completed, i, allResolutions, prevPatterns, cfg) {
  const out = {};
  for (const id of AGREEMENT_PATTERN_IDS) out[id] = { id, name: AGREEMENT_PATTERN_NAMES[id].name, windows: {} };
  for (const n of cfg.windows) {
    const prevOf = (id) => prevPatterns?.[id]?.windows[n] ?? null;
    if (i + 1 < n) {
      for (const id of AGREEMENT_PATTERN_IDS) {
        out[id].windows[n] = {
          window: n,
          conditions: [],
          matching: 0,
          contradicting: 0,
          evaluable: 0,
          matchingCandles: 0,
          validCandles: 0,
          persistence: null,
          run: 0,
          state: "INSUFFICIENT_DATA",
          previousState: prevOf(id)?.state ?? null
        };
      }
      continue;
    }
    const win = completed.slice(i + 1 - n, i + 1);
    const from = win[0].time;
    const to = win[win.length - 1].time;
    const resolutions = allResolutions.filter((r) => r.resolvedTime >= from && r.resolvedTime <= to);
    const valid = win.filter((c) => c.atr != null && c.totalEffort > 0).length;
    for (const id of AGREEMENT_PATTERN_IDS) {
      const conditions = agreementConditions(id, { win, cfg, resolutions });
      const matching = conditions.filter((c) => c.status === "MATCH").length;
      const contradicting = conditions.filter((c) => c.status === "CONTRA").length;
      const evaluable = conditions.filter((c) => c.status !== "NA").length;
      const marks = win.map((c, k) => candleMatch(id, c, k > 0 ? win[k - 1] : completed[i - n] ?? null, cfg));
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
        previousState: prevW?.state ?? null
      };
    }
  }
  return out;
}
var ACTIVE2 = ["EMERGING", "PERSISTENT", "STRENGTHENING"];
var STRONG = ["PERSISTENT", "STRENGTHENING"];
var BULLISH = ["BULLISH_EMERGING", "BULLISH_CONTINUATION", "BULLISH_WEAKENING"];
var BEARISH = ["BEARISH_EMERGING", "BEARISH_CONTINUATION", "BEARISH_WEAKENING"];
function nextMarketState(patterns, primaryWindow, prev) {
  const st = (id) => patterns[id].windows[primaryWindow]?.state ?? "INSUFFICIENT_DATA";
  const act = (id) => ACTIVE2.includes(st(id));
  const previous = prev?.state ?? null;
  const supporting = [];
  const contradicting = [];
  const note = (ids, list) => {
    for (const id of ids) if (act(id)) list.push(`${id} ${AGREEMENT_PATTERN_NAMES[id].name} (${st(id)})`);
  };
  let state;
  let reason;
  const bull = act("A") || act("C");
  const bear = act("B") || act("D");
  if (AGREEMENT_PATTERN_IDS.every((id) => st(id) === "INSUFFICIENT_DATA")) {
    state = "INSUFFICIENT_DATA";
    reason = `fewer than ${primaryWindow} completed candles with data`;
  } else if (bull && bear) {
    state = "CONFLICTING";
    note(["A", "C"], supporting);
    note(["B", "D"], contradicting);
    reason = "bullish and bearish patterns active together";
  } else if (bull) {
    note(["A", "C"], supporting);
    note(["E", "G"], contradicting);
    if (act("E")) {
      state = "BULLISH_WEAKENING";
      reason = "bullish pattern active but buying weakness present";
    } else if (STRONG.includes(st("A"))) {
      state = "BULLISH_CONTINUATION";
      reason = "bullish continuation persistent";
    } else {
      state = "BULLISH_EMERGING";
      reason = act("C") && !act("A") ? "bullish reversal candidate active" : "bullish continuation emerging";
    }
  } else if (bear) {
    note(["B", "D"], supporting);
    note(["F", "G"], contradicting);
    if (act("F")) {
      state = "BEARISH_WEAKENING";
      reason = "bearish pattern active but selling weakness present";
    } else if (STRONG.includes(st("B"))) {
      state = "BEARISH_CONTINUATION";
      reason = "bearish continuation persistent";
    } else {
      state = "BEARISH_EMERGING";
      reason = act("D") && !act("B") ? "bearish reversal candidate active" : "bearish continuation emerging";
    }
  } else if (previous && BULLISH.includes(previous) && (act("E") || st("A") === "WEAKENING")) {
    state = "BULLISH_WEAKENING";
    note(["E"], supporting);
    reason = "bullish evidence faded; buying weakness or weakening continuation";
  } else if (previous && BEARISH.includes(previous) && (act("F") || st("B") === "WEAKENING")) {
    state = "BEARISH_WEAKENING";
    note(["F"], supporting);
    reason = "bearish evidence faded; selling weakness or weakening continuation";
  } else {
    state = "UNRESOLVED";
    note(["G"], supporting);
    reason = act("G") ? "uncertain market: unresolved activity and conflicting migration" : "no directional evidence";
  }
  return {
    state,
    previous,
    duration: previous === state ? prev.duration + 1 : 1,
    supporting,
    contradicting,
    reason: previous && previous !== state ? `${previous} \u2192 ${state}: ${reason}` : reason
  };
}
function cloneCarry(c) {
  return { ...c, pending: [...c.pending], stats: { ...c.stats }, resolutions: [...c.resolutions], completed: [...c.completed] };
}
function fingerprint(bar) {
  const lv = bar.levels;
  const n = bar.levels instanceof Map ? bar.levels.size : lv?.length ?? -1;
  let buy = bar.totalBuy;
  let sell = bar.totalSell;
  if (!finite2(buy) || !finite2(sell)) {
    buy = 0;
    sell = 0;
    const list = bar.levels instanceof Map ? [...bar.levels.values()] : [...bar.levels];
    for (const l of list) {
      buy += Number(l?.buy) || 0;
      sell += Number(l?.sell) || 0;
    }
  }
  return `${bar.open}|${bar.high}|${bar.low}|${bar.close}|${buy}|${sell}|${n}`;
}
function buildCandle(bar, index, bars, provisional, carry, cfg, disCfg) {
  const { boxes, skipped, totalVolume } = stateBoxes(bar, disCfg);
  const s = stateStrength(boxes);
  const tick = disCfg.tickSize ?? tickSize(Math.abs(finite2(bar.close) ? bar.close : 0));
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
    centers: s.centers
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
    machine: null
  };
}
function withLive(bar, liveClose) {
  if (!finite2(liveClose)) return bar;
  return { ...bar, close: liveClose, high: Math.max(bar.high, liveClose), low: Math.min(bar.low, liveClose) };
}
var AgreementTracker = class {
  config;
  disConfig;
  frozen = /* @__PURE__ */ new Map();
  constructor(config = {}) {
    this.config = resolveAgreementConfig(config);
    this.disConfig = resolveDisagreementConfig(this.config.disagreement);
  }
  update(bars, options = {}) {
    const cfg = this.config;
    const lastLive = !!options.lastIsLive && bars.length > 0;
    const out = [];
    let carry = { prev: null, pending: [], stats: EMPTY_STATS(), sumElapsed: 0, resolutions: [], completed: [] };
    let dirty = false;
    const seen = /* @__PURE__ */ new Set();
    for (let index = 0; index < bars.length; index++) {
      const raw = bars[index];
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
      const { stillPending, resolutions } = resolvePending(carry.pending, c.close, c.time, cfg.unresolvedExpiry);
      const created = c.boxes.filter((b) => b.state === "UB" || b.state === "US").map((b) => ({ originTime: c.time, low: b.low, high: b.high, delta: b.delta, volume: b.volume, direction: b.state === "UB" ? 1 : -1, state: b.state, elapsed: 0 }));
      const pending = [...stillPending, ...created];
      const sumElapsed = carry.sumElapsed + resolutions.filter((r) => r.resolution !== "EXPIRED").reduce((a, r) => a + r.elapsed, 0);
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
        completed: completed.slice(-Math.max(...cfg.windows, 2))
      };
      this.frozen.set(raw.time, { key, candle: c, carry: cloneCarry(carry) });
      out.push(c);
    }
    for (const t of this.frozen.keys()) if (!seen.has(t)) this.frozen.delete(t);
    return out;
  }
};
function analyzeAgreement(bars, options = {}) {
  return new AgreementTracker(options.config).update(bars, options);
}
function agreementPanel(c, cfg = AGREEMENT_DEFAULTS) {
  const w = c.windows?.[cfg.primaryWindow] ?? null;
  const mig = (s) => {
    const d = w?.direction[s];
    return d == null ? null : d;
  };
  const machine = c.machine;
  const head = c.patterns ? AGREEMENT_PATTERN_IDS.map((id) => c.patterns[id].windows[cfg.primaryWindow]).find((x) => x && ACTIVE2.includes(x.state)) ?? null : null;
  return {
    baMigration: mig("BA"),
    saMigration: mig("SA"),
    agreementBalance: c.agreementBalance,
    disagreementBalance: c.disagreementBalance,
    unresolvedEffort: c.ratio.UB == null ? null : (c.ratio.UB ?? 0) + (c.ratio.US ?? 0),
    persistence: head ? { matching: head.matchingCandles, valid: head.validCandles } : null,
    marketState: c.provisional ? null : machine?.state ?? null
  };
}
export {
  AGREEMENT_DEFAULTS,
  AGREEMENT_PATTERN_IDS,
  AGREEMENT_PATTERN_NAMES,
  AgreementTracker,
  BOX_STATES,
  CENTER_STATES,
  CHART_TRANSITIONS,
  MEANINGFUL_TRANSITIONS,
  MIGRATING_STATES,
  agreementPanel,
  agreementPatterns,
  analyzeAgreement,
  boxState,
  boxTransitions,
  migrationWindowStats,
  nextMarketState,
  resolveAgreementConfig,
  resolvePending,
  stateBoxes,
  stateMigration,
  stateStrength
};
