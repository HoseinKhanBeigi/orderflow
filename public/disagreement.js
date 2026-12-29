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
var DISAGREEMENT_PRESETS = {
  STRICT: { minVolumeShare: 0.05, minImbalance: 0.4, minResponseTicks: 3, minStrength: 0.01 },
  NORMAL: {},
  LOOSE: { minVolumeShare: 0.01, minImbalance: 0.1, minResponseTicks: 1, minStrength: 1e-3 },
  RAW: { minVolume: 0, minVolumeShare: 0, minImbalance: 0, minResponseTicks: 0, minStrength: 0 }
};
var EMPTY_COUNTS = () => ({
  BUY_AGREEMENT: 0,
  BUY_DISAGREEMENT: 0,
  SELL_AGREEMENT: 0,
  SELL_DISAGREEMENT: 0,
  UNRESOLVED: 0,
  BALANCED: 0
});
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
function globalDisagreement(candleDelta, priceResponse) {
  if (!finite(candleDelta) || !finite(priceResponse)) return { global: "NEUTRAL", side: null };
  if (candleDelta > 0 && priceResponse < 0) return { global: "GLOBAL_BUY_DISAGREEMENT", side: "BUY" };
  if (candleDelta < 0 && priceResponse > 0) return { global: "GLOBAL_SELL_DISAGREEMENT", side: "SELL" };
  if (candleDelta > 0 && priceResponse > 0) return { global: "GLOBAL_AGREEMENT", side: "BUY" };
  if (candleDelta < 0 && priceResponse < 0) return { global: "GLOBAL_AGREEMENT", side: "SELL" };
  return { global: "NEUTRAL", side: null };
}
function ratio(part, whole) {
  return whole > 0 ? part / whole : null;
}
function analyzeDisagreementCandle(bar, options = {}) {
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
      case "BUY_DISAGREEMENT":
        buyDis += abs;
        buyPx += abs * box.price;
        buyStrength += box.strength;
        maxBuyStrength = Math.max(maxBuyStrength, box.strength);
        if (box.significant) sigBuy++;
        break;
      case "SELL_DISAGREEMENT":
        sellDis += abs;
        sellPx += abs * box.price;
        sellStrength += box.strength;
        maxSellStrength = Math.max(maxSellStrength, box.strength);
        if (box.significant) sigSell++;
        break;
      case "BUY_AGREEMENT":
        buyAgr += abs;
        break;
      case "SELL_AGREEMENT":
        sellAgr += abs;
        break;
      case "UNRESOLVED":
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
    tick: cfg.tickSize ?? tickSize(refPx),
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
    sequence: null
  };
}
function slope(values) {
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
function trendOf(s, eps) {
  if (s == null) return null;
  if (s > eps) return "INCREASING";
  if (s < -eps) return "DECREASING";
  return "FLAT";
}
function polarityOf(c, cfg) {
  const db = c.disagreementBalance;
  if (db == null || Math.abs(db) < cfg.polarityMinBalance) return "NONE";
  return db > 0 ? "SELL" : "BUY";
}
function repeatedZones(rows, cfg) {
  const zones = /* @__PURE__ */ new Map();
  for (const row of rows) {
    const seen = /* @__PURE__ */ new Set();
    for (const box of row.boxes) {
      if (!box.significant) continue;
      const side = box.classification === "BUY_DISAGREEMENT" ? "BUY" : box.classification === "SELL_DISAGREEMENT" ? "SELL" : null;
      if (!side) continue;
      const width = box.tick * cfg.zoneTicks;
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
  return [...zones.values()].filter((z) => z.times.length >= 2).map((z) => ({ side: z.side, low: z.low, high: z.high, count: z.times.length, times: z.times })).sort((a, b) => b.count - a.count || b.high - a.high);
}
function windowStats(rows, polarities, cfg) {
  const buy = rows.map((r) => r.buyDisagreementRatio);
  const sell = rows.map((r) => r.sellDisagreementRatio);
  const bal = rows.map((r) => r.disagreementBalance);
  const tick = rows[rows.length - 1].tick || 1;
  const buyC = rows.map((r) => r.buyCentroid == null ? null : r.buyCentroid / tick);
  const sellC = rows.map((r) => r.sellCentroid == null ? null : r.sellCentroid / tick);
  const definedBal = bal.filter((v) => v != null);
  let transitions = 0;
  let last = null;
  for (const p of polarities) {
    if (p === "NONE") continue;
    if (last && p !== last) transitions++;
    last = p;
  }
  const buySlope = slope(buy);
  const sellSlope = slope(sell);
  return {
    size: rows.length,
    fromTime: rows[0].time,
    toTime: rows[rows.length - 1].time,
    buySlope,
    sellSlope,
    balanceSlope: slope(bal),
    buyTrend: trendOf(buySlope, cfg.trendEpsilon),
    sellTrend: trendOf(sellSlope, cfg.trendEpsilon),
    balanceChange: definedBal.length >= 2 ? definedBal[definedBal.length - 1] - definedBal[0] : null,
    polarityTransitions: transitions,
    buyMigrationTicks: slope(buyC),
    sellMigrationTicks: slope(sellC),
    repeatedZones: repeatedZones(rows, cfg)
  };
}
function attachDisagreementSequences(candles, config = {}, reuse) {
  const cfg = resolveDisagreementConfig(config);
  const completed = candles.filter((c) => !c.provisional);
  const polarities = completed.map((c) => polarityOf(c, cfg));
  let buyStreak = 0;
  let sellStreak = 0;
  let anyStreak = 0;
  let prevPolarity = "NONE";
  completed.forEach((c, i) => {
    const buyOn = (c.buyDisagreementRatio ?? 0) >= cfg.persistenceMinRatio && c.buyDisagreement > 0;
    const sellOn = (c.sellDisagreementRatio ?? 0) >= cfg.persistenceMinRatio && c.sellDisagreement > 0;
    buyStreak = buyOn ? buyStreak + 1 : 0;
    sellStreak = sellOn ? sellStreak + 1 : 0;
    anyStreak = buyOn || sellOn ? anyStreak + 1 : 0;
    const polarity = polarities[i];
    const cached = reuse?.(i, c);
    if (cached) {
      c.sequence = { ...cached, buyStreak, sellStreak, anyStreak, previousPolarity: prevPolarity, polarity, polarityTransition: polarity !== "NONE" && prevPolarity !== "NONE" && polarity !== prevPolarity };
    } else {
      const windows = {};
      for (const n of cfg.windows) {
        windows[n] = i + 1 >= n ? windowStats(completed.slice(i + 1 - n, i + 1), polarities.slice(i + 1 - n, i + 1), cfg) : null;
      }
      c.sequence = {
        polarity,
        previousPolarity: prevPolarity,
        polarityTransition: polarity !== "NONE" && prevPolarity !== "NONE" && polarity !== prevPolarity,
        buyStreak,
        sellStreak,
        anyStreak,
        windows
      };
    }
    if (polarity !== "NONE") prevPolarity = polarity;
  });
  for (const c of candles) if (c.provisional) c.sequence = null;
  return candles;
}
var DISAGREEMENT_POSITION_DEFAULTS = {
  minEdge: 0.15,
  maxUnresolved: 0.5
};
function disagreementPosition(candle, config = {}) {
  const cfg = { ...DISAGREEMENT_POSITION_DEFAULTS, ...config };
  const total = candle.totalDirectionalEffort;
  if (!(total > 0) || candle.buyDisagreementRatio == null || candle.sellDisagreementRatio == null) {
    return { side: "WAIT", edge: null, buyDisagreement: null, sellDisagreement: null, unresolved: null, reason: "no directional effort" };
  }
  const bd = candle.buyDisagreementRatio;
  const sd = candle.sellDisagreementRatio;
  const un = candle.unresolvedEffort / total;
  const edge = sd - bd;
  const base = { edge, buyDisagreement: bd, sellDisagreement: sd, unresolved: un };
  if (un >= cfg.maxUnresolved) return { side: "WAIT", ...base, reason: "most effort is unresolved at the close" };
  if (edge >= cfg.minEdge) return { side: "BUY", ...base, reason: "sellers failed: sell disagreement outweighs buy disagreement" };
  if (edge <= -cfg.minEdge) return { side: "SELL", ...base, reason: "buyers failed: buy disagreement outweighs sell disagreement" };
  return { side: "WAIT", ...base, reason: "buy and sell disagreement too close" };
}
function liveBar(bar, liveClose) {
  return finite(liveClose) ? { ...bar, close: liveClose } : bar;
}
function analyzeDisagreementSeries(bars, options = {}) {
  const cfg = resolveDisagreementConfig(options.config);
  const lastLive = !!options.lastIsLive && bars.length > 0;
  const out = bars.map((bar, index) => {
    const provisional = lastLive && index === bars.length - 1;
    return analyzeDisagreementCandle(provisional ? liveBar(bar, options.liveClose) : bar, { index, provisional, config: cfg });
  });
  return attachDisagreementSequences(out, cfg);
}
function fingerprint(bar) {
  const lv = bar.levels;
  const n = lv instanceof Map ? lv.size : lv?.length ?? -1;
  if (finite(bar.totalBuy) && finite(bar.totalSell)) {
    return `${bar.open}|${bar.high}|${bar.low}|${bar.close}|${bar.totalBuy}|${bar.totalSell}|${n}`;
  }
  let buy = 0;
  let sell = 0;
  for (const l of levelList(bar.levels)) {
    buy += Number(l?.buy) || 0;
    sell += Number(l?.sell) || 0;
  }
  return `${bar.open}|${bar.high}|${bar.low}|${bar.close}|${buy}|${sell}|${n}`;
}
var DisagreementTracker = class {
  config;
  frozen = /* @__PURE__ */ new Map();
  rev = 0;
  constructor(config = {}) {
    this.config = resolveDisagreementConfig(config);
  }
  update(bars, options = {}) {
    const lastLive = !!options.lastIsLive && bars.length > 0;
    const seen = /* @__PURE__ */ new Set();
    const out = bars.map((bar, index) => {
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
    const maxW = this.config.windows[this.config.windows.length - 1] ?? 1;
    const completed = out.filter((c) => !c.provisional);
    const revs = completed.map((c) => this.frozen.get(c.time)?.rev ?? 0);
    const stamps = completed.map((_, i) => {
      const from = Math.max(0, i + 1 - maxW);
      let maxRev = 0;
      for (let k = from; k <= i; k++) if (revs[k] > maxRev) maxRev = revs[k];
      return `${completed[from].time}|${i + 1 - from}|${maxRev}`;
    });
    attachDisagreementSequences(out, this.config, (i, c) => {
      const f = this.frozen.get(c.time);
      return f && f.seq && f.seqStamp === stamps[i] ? f.seq : null;
    });
    completed.forEach((c, i) => {
      const f = this.frozen.get(c.time);
      if (f && c.sequence) {
        f.seqStamp = stamps[i];
        f.seq = c.sequence;
      }
    });
    return out;
  }
};
export {
  DISAGREEMENT_DEFAULTS,
  DISAGREEMENT_POSITION_DEFAULTS,
  DISAGREEMENT_PRESETS,
  DisagreementTracker,
  analyzeDisagreementCandle,
  analyzeDisagreementSeries,
  attachDisagreementSequences,
  classifyBox,
  classifyDisagreementBoxes,
  closePosition,
  disagreementPosition,
  globalDisagreement,
  resolveDisagreementConfig,
  responseTicks
};
