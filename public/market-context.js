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
function globalDisagreement(candleDelta2, priceResponse) {
  if (!finite(candleDelta2) || !finite(priceResponse)) return { global: "NEUTRAL", side: null };
  if (candleDelta2 > 0 && priceResponse < 0) return { global: "GLOBAL_BUY_DISAGREEMENT", side: "BUY" };
  if (candleDelta2 < 0 && priceResponse > 0) return { global: "GLOBAL_SELL_DISAGREEMENT", side: "SELL" };
  if (candleDelta2 > 0 && priceResponse > 0) return { global: "GLOBAL_AGREEMENT", side: "BUY" };
  if (candleDelta2 < 0 && priceResponse < 0) return { global: "GLOBAL_AGREEMENT", side: "SELL" };
  return { global: "NEUTRAL", side: null };
}
function ratio(part, whole) {
  return whole > 0 ? part / whole : null;
}
function analyzeDisagreementCandle(bar, options = {}) {
  const cfg = resolveDisagreementConfig(options.config);
  const { boxes, skipped, totalVolume } = classifyDisagreementBoxes(bar.levels, bar, cfg);
  const counts = EMPTY_COUNTS();
  let candleDelta2 = 0;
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
    candleDelta2 += box.delta;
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
  const g = globalDisagreement(candleDelta2, priceResponse);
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
    candleDelta: candleDelta2,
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
function finite2(n) {
  return typeof n === "number" && Number.isFinite(n);
}
function clean2(n) {
  return Number(n.toFixed(10));
}
function resolveMarketContextConfig(config = {}) {
  const out = { ...MARKET_CONTEXT_DEFAULTS };
  for (const [k, v] of Object.entries(config)) {
    if (v !== void 0) out[k] = v;
  }
  for (const key of [
    "expansionBodyAtr",
    "minDisplacementAtr",
    "minDisplacementAbs",
    "migrationStableAtr",
    "slopeEps",
    "slopeEpsAtr",
    "persistenceMin",
    "retainMin",
    "centerTolAtr",
    "boundaryTolAtr",
    "disagreementMinRatio"
  ]) {
    if (!finite2(out[key]) || out[key] < 0) throw new RangeError(`${key} must be a finite number \u2265 0`);
  }
  for (const key of ["atrLookback", "minAtrBars", "effortLookback", "effortMinHistory"]) {
    if (!finite2(out[key]) || out[key] < 1) throw new RangeError(`${key} must be \u2265 1`);
  }
  if (!(out.weakEffortPct >= 0 && out.weakEffortPct < out.strongEffortPct && out.strongEffortPct <= 100)) {
    throw new RangeError("effort percentiles must satisfy 0 \u2264 weak < strong \u2264 100");
  }
  out.windows = [...new Set((out.windows ?? []).map((w) => Math.round(w)))].filter((w) => w >= 2).sort((a, b) => a - b);
  if (!out.windows.includes(out.primaryWindow)) out.primaryWindow = out.windows[Math.floor(out.windows.length / 2)] ?? 3;
  resolveDisagreementConfig(out.disagreement);
  return out;
}
function weightedCenter(boxes, w) {
  let num = 0;
  let den = 0;
  for (const b of boxes) {
    const x = w(b);
    if (!(x > 0)) continue;
    num += b.price * x;
    den += x;
  }
  return den > 0 ? clean2(num / den) : null;
}
function sideOf(close, low, high) {
  if (close > high) return "ABOVE";
  if (close < low) return "BELOW";
  return "INSIDE";
}
function dominantBox(boxes, close, w) {
  let max = 0;
  for (const b of boxes) max = Math.max(max, w(b));
  if (!(max > 0)) return null;
  const tied = boxes.filter((b) => w(b) === max);
  tied.sort((a, b) => Math.abs(a.price - close) - Math.abs(b.price - close) || b.price - a.price);
  const pick = tied[0];
  return { price: pick.price, low: pick.low, high: pick.high, value: max, close: sideOf(close, pick.low, pick.high), tieCount: tied.length };
}
function share(part, whole) {
  return whole > 0 ? part / whole : null;
}
function perAtr(v, atr) {
  return v == null || atr == null ? null : v / atr;
}
function diffOrNull(a, b) {
  return finite2(a) && finite2(b) ? clean2(a - b) : null;
}
function spatialConcentration(dis, atr, prev, config = MARKET_CONTEXT_DEFAULTS) {
  const boxes = dis.boxes;
  const close = dis.close;
  const volumeCenter = weightedCenter(boxes, (b) => b.volume);
  const buyCenter = weightedCenter(boxes, (b) => b.ask);
  const sellCenter = weightedCenter(boxes, (b) => b.bid);
  const effortCenter = weightedCenter(boxes, (b) => Math.abs(b.delta));
  const vs = (c) => c == null || atr == null ? null : (close - c) / atr;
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
  let volumeMigrationDir = null;
  if (volumeMigration != null) {
    const band = atr == null ? 0 : config.migrationStableAtr * atr;
    volumeMigrationDir = Math.abs(volumeMigration) <= band ? "STABLE" : volumeMigration > 0 ? "UP" : "DOWN";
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
      buyAbove,
      buyBelow,
      buyInside,
      sellAbove,
      sellBelow,
      sellInside,
      buyAbovePct: share(buyAbove, buyTotal),
      buyBelowPct: share(buyBelow, buyTotal),
      buyInsidePct: share(buyInside, buyTotal),
      sellAbovePct: share(sellAbove, sellTotal),
      sellBelowPct: share(sellBelow, sellTotal),
      sellInsidePct: share(sellInside, sellTotal)
    },
    dominant: {
      poc: dominantBox(boxes, close, (b) => b.volume),
      maxBuy: dominantBox(boxes, close, (b) => b.ask),
      maxSell: dominantBox(boxes, close, (b) => b.bid),
      maxAbsDelta: dominantBox(boxes, close, (b) => Math.abs(b.delta)),
      strongestBuyDisagreement: dominantBox(boxes, close, (b) => b.classification === "BUY_DISAGREEMENT" ? b.strength : 0),
      strongestSellDisagreement: dominantBox(boxes, close, (b) => b.classification === "SELL_DISAGREEMENT" ? b.strength : 0)
    },
    volumeMigration,
    buyMigration,
    sellMigration,
    effortMigration,
    volumeMigrationAtr,
    buyMigrationAtr: perAtr(buyMigration, atr),
    sellMigrationAtr: perAtr(sellMigration, atr),
    effortMigrationAtr: perAtr(effortMigration, atr),
    volumeMigrationDir
  };
}
function territoryRetention(origin, destination, close) {
  const movement = destination - origin;
  if (!finite2(movement) || movement === 0 || !finite2(close)) return null;
  return clean2((close - origin) / movement);
}
var CONTEXT_FEATURES = [
  "delta",
  "normalizedEffort",
  "internalResponse",
  "structuralResponse",
  "buyDisagreementRatio",
  "sellDisagreementRatio",
  "disagreementBalance",
  "volumeCenter",
  "buyCenter",
  "sellCenter",
  "effortCenter",
  "volumeMigration",
  "buyMigration",
  "sellMigration",
  "effortMigration",
  "territoryRetention",
  "retentionChange",
  "opposingEffort",
  "bodyMigration"
];
var PATTERN_NAMES = {
  A: { name: "Increasing buying disagreement", short: "BUY DIS \u2191" },
  B: { name: "Increasing selling disagreement", short: "SELL DIS \u2191" },
  C: { name: "Bullish territory retention", short: "BULL HOLD" },
  D: { name: "Bearish territory retention", short: "BEAR HOLD" },
  E: { name: "Increasing bullish effectiveness", short: "BULL EFF \u2191" },
  F: { name: "Increasing bearish effectiveness", short: "BEAR EFF \u2191" },
  G: { name: "Structural failure", short: "STRUCT FAIL" },
  H: { name: "Context transition", short: "TRANSITION" }
};
var PATTERN_IDS = ["A", "B", "C", "D", "E", "F", "G", "H"];
function percentileOf(value, prior) {
  if (!prior.length) return null;
  let le = 0;
  for (const p of prior) if (p <= value) le++;
  return le / prior.length * 100;
}
function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function effortLevel(pct, value, cfg) {
  if (value <= 0) return "LOW";
  if (pct == null) return null;
  if (pct >= cfg.strongEffortPct) return "HIGH";
  if (pct <= cfg.weakEffortPct) return "LOW";
  return "NORMAL";
}
function structure(bar, prev, atr) {
  const internal = clean2(bar.close - bar.open);
  const bodyCenter = (bar.open + bar.close) / 2;
  const structural = prev ? clean2(bar.close - prev.close) : null;
  const bodyMigration = prev ? clean2(bodyCenter - (prev.open + prev.close) / 2) : null;
  const has = !!prev;
  return {
    internalResponse: internal,
    structuralResponse: structural,
    bodyCenter,
    bodyMigration,
    internalResponseAtr: perAtr(internal, atr),
    structuralResponseAtr: perAtr(structural, atr),
    bodyMigrationAtr: perAtr(bodyMigration, atr),
    higherHigh: has ? bar.high > prev.high : null,
    higherLow: has ? bar.low > prev.low : null,
    lowerHigh: has ? bar.high < prev.high : null,
    lowerLow: has ? bar.low < prev.low : null,
    breachedPrevHigh: has ? bar.high > prev.high : null,
    breachedPrevLow: has ? bar.low < prev.low : null,
    acceptedAbove: has ? bar.close > prev.high : null,
    acceptedBelow: has ? bar.close < prev.low : null,
    failedBreakUp: has ? bar.high > prev.high && bar.close <= prev.high : null,
    failedBreakDown: has ? bar.low < prev.low && bar.close >= prev.low : null
  };
}
function minMove(atr, cfg) {
  return Math.max(cfg.minDisplacementAbs, atr == null ? 0 : cfg.minDisplacementAtr * atr);
}
function territoryRef(method, ref, close, delta, prevSame, effortBaseline, enoughHistory, cfg) {
  const movement = clean2(ref.close - ref.open);
  const retention = territoryRetention(ref.open, ref.close, close);
  if (retention == null) return null;
  const direction = movement > 0 ? 1 : -1;
  const supporting = Math.max(0, direction * delta);
  const opposing = Math.max(0, -direction * delta);
  const same = prevSame && prevSame.refTime === ref.time ? prevSame : null;
  const opposingPct = enoughHistory ? percentileOf(opposing, effortBaseline) : null;
  const opposingLevel = effortLevel(opposingPct, opposing, cfg);
  const retentionChange = same ? clean2(retention - same.retention) : null;
  const minRetention = same ? Math.min(same.minRetention, retention) : retention;
  const attempt = opposing > 0 && opposingLevel != null && opposingLevel !== "LOW" && retention > 0 ? 1 : 0;
  const strongOpp = opposingLevel === "HIGH";
  const weakOpp = opposingLevel === "LOW";
  const supportingRising = same ? supporting > same.supportingEffort : false;
  return {
    method,
    refTime: ref.time,
    origin: ref.open,
    destination: ref.close,
    movement,
    direction,
    retention,
    retracement: clean2(1 - retention),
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
      risingSupportLimitedExpansion: supportingRising && retentionChange != null && retentionChange <= 0
    }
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
function featureWindowStats(values) {
  const v = values.filter(finite2);
  const m = mean(v);
  const std = v.length >= 2 && m != null ? Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1)) : null;
  const diffs = [];
  for (let i = 1; i < v.length; i++) diffs.push(v[i] - v[i - 1]);
  let risingRun = 0;
  let fallingRun = 0;
  for (let i = diffs.length - 1; i >= 0 && diffs[i] > 0; i--) risingRun++;
  for (let i = diffs.length - 1; i >= 0 && diffs[i] < 0; i--) fallingRun++;
  const lastDiff = diffs[diffs.length - 1];
  const nonZero = diffs.filter((d) => d !== 0);
  const directionalPersistence = lastDiff == null || lastDiff === 0 || !nonZero.length ? null : nonZero.filter((d) => Math.sign(d) === Math.sign(lastDiff)).length / nonZero.length;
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
    last: v.length ? v[v.length - 1] : null,
    diff1: diffs.length ? diffs[diffs.length - 1] : null,
    diff2: diffs.length >= 2 ? diffs[diffs.length - 1] - diffs[diffs.length - 2] : null,
    mean: m,
    std,
    slope: slope(values),
    risingRun,
    fallingRun,
    directionalPersistence,
    signReversals
  };
}
function frac(xs, pred) {
  const v = xs.filter(finite2);
  return v.length ? v.filter(pred).length / v.length : null;
}
function cond(id, text, status, value) {
  return { id, text, status, value: value == null || !Number.isFinite(value) ? null : value };
}
function slopeCond(id, text, s, eps, want) {
  if (s == null) return cond(id, text, "NA", null);
  if (want * s > eps) return cond(id, text, "MATCH", s);
  if (want * s < -eps) return cond(id, text, "CONTRA", s);
  return cond(id, text, "NEUTRAL", s);
}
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
function candleMatches(id, w, cfg) {
  const r = w.row;
  const s = r.spatial;
  const exp = r.territory.expansion;
  switch (id) {
    case "A":
      if (r.buyDisagreementRatio == null || s.closeVsBuyCenter == null) return null;
      return r.delta > 0 && r.buyDisagreementRatio >= cfg.disagreementMinRatio && s.closeVsBuyCenter <= cfg.centerTolAtr;
    case "B":
      if (r.sellDisagreementRatio == null || s.closeVsSellCenter == null) return null;
      return r.delta < 0 && r.sellDisagreementRatio >= cfg.disagreementMinRatio && s.closeVsSellCenter >= -cfg.centerTolAtr;
    case "C":
      if (!exp) return null;
      return exp.direction === 1 && exp.opposingEffort > 0 && exp.retention >= cfg.retainMin;
    case "D":
      if (!exp) return null;
      return exp.direction === -1 && exp.opposingEffort > 0 && exp.retention >= cfg.retainMin;
    case "E":
      if (r.structure.structuralResponse == null || s.volumeMigration == null) return null;
      return r.structure.structuralResponse > 0 && s.volumeMigration > 0;
    case "F":
      if (r.structure.structuralResponse == null || s.volumeMigration == null) return null;
      return r.structure.structuralResponse < 0 && s.volumeMigration < 0;
    case "G":
      if (r.structure.failedBreakUp == null) return null;
      return !!(r.structure.failedBreakUp || r.structure.failedBreakDown);
    case "H":
      return null;
    // filled by the caller: needs the previous body migration.
    default:
      return null;
  }
}
function sameRef(win, pick) {
  const ref = win[win.length - 1].row.territory.expansion;
  return win.map((w) => {
    const t = w.row.territory.expansion;
    return ref && t && t.refTime === ref.refTime ? pick(t) : null;
  });
}
function patternConditions(id, win, cfg) {
  const last = win[win.length - 1].row;
  const atr = last.atr;
  const eps = cfg.slopeEps;
  const epsA = cfg.slopeEpsAtr;
  const pMin = cfg.persistenceMin;
  const col = (f) => win.map((w) => w.v[f]);
  const atrCol = (f) => win.map((w) => w.v[f] == null || w.row.atr == null ? null : w.v[f] / w.row.atr);
  const scaled = (f) => win.map((w) => w.row.effortScale && w.row.effortScale > 0 ? f(w.row) / w.row.effortScale : null);
  const exp = last.territory.expansion;
  switch (id) {
    case "A":
    case "B": {
      const side = id === "A" ? 1 : -1;
      const pWith = frac(col("delta"), (d) => side * d > 0);
      const pAgainst = frac(col("delta"), (d) => side * d < 0);
      const effort = pWith == null ? cond("effort", side > 0 ? "positive effort persists" : "negative effort persists", "NA", null) : pWith >= pMin ? cond("effort", side > 0 ? "positive effort persists" : "negative effort persists", "MATCH", pWith) : (pAgainst ?? 0) >= pMin ? cond("effort", side > 0 ? "positive effort persists" : "negative effort persists", "CONTRA", pWith) : cond("effort", side > 0 ? "positive effort persists" : "negative effort persists", "NEUTRAL", pWith);
      const disSlope = slope(col(side > 0 ? "buyDisagreementRatio" : "sellDisagreementRatio"));
      const prog = slope(atrCol("structuralResponse"));
      const vs = win.map((w) => side > 0 ? w.row.spatial.closeVsBuyCenter : w.row.spatial.closeVsSellCenter);
      const vsLast = vs[vs.length - 1] ?? null;
      const vsSlope = slope(vs);
      const centerText = side > 0 ? "close struggles above buying centre" : "close struggles below selling centre";
      let center;
      if (vsLast == null) center = cond("center", centerText, "NA", null);
      else if (side * vsLast <= cfg.centerTolAtr || vsSlope != null && side * vsSlope < -epsA) center = cond("center", centerText, "MATCH", vsLast);
      else if (vsSlope != null && side * vsSlope >= 0) center = cond("center", centerText, "CONTRA", vsLast);
      else center = cond("center", centerText, "NEUTRAL", vsLast);
      return [
        effort,
        slopeCond("disagreement", side > 0 ? "buying disagreement increases" : "selling disagreement increases", disSlope, eps, 1),
        slopeCond("progress", side > 0 ? "upward progress deteriorates" : "downward progress deteriorates", prog, epsA, side > 0 ? -1 : 1),
        center
      ];
    }
    case "C":
    case "D": {
      const dir = id === "C" ? 1 : -1;
      const label = dir > 0 ? "bullish" : "bearish";
      const exists = !exp ? cond("reference", `previous ${label} expansion exists`, "NA", null) : cond("reference", `previous ${label} expansion exists`, exp.direction === dir ? "MATCH" : "CONTRA", exp.movement);
      if (!exp || exp.direction !== dir) {
        return [
          exists,
          cond("opposing", `opposing ${dir > 0 ? "selling" : "buying"} effort increases`, "NA", null),
          cond("retained", `significant ${label} territory remains`, "NA", null),
          cond("origin", `${dir > 0 ? "sellers" : "buyers"} fail to erase the origin`, "NA", null)
        ];
      }
      const opp = sameRef(win, (t) => t.opposingEffort);
      const oppScaled = opp.map((o, i) => o == null || !win[i].row.effortScale ? null : o / win[i].row.effortScale);
      return [
        exists,
        slopeCond("opposing", `opposing ${dir > 0 ? "selling" : "buying"} effort increases`, slope(oppScaled), eps, 1),
        cond("retained", `significant ${label} territory remains`, exp.retention >= cfg.retainMin ? "MATCH" : "CONTRA", exp.retention),
        cond("origin", `${dir > 0 ? "sellers" : "buyers"} fail to erase the origin`, exp.originErased ? "CONTRA" : "MATCH", exp.minRetention)
      ];
    }
    case "E":
    case "F": {
      const dir = id === "E" ? 1 : -1;
      const label = dir > 0 ? "bullish" : "bearish";
      const prog = slope(atrCol("structuralResponse"));
      const effort = slope(scaled((r) => Math.max(0, dir * r.delta)));
      const vc = atr == null ? null : slope(win.map((w) => w.row.spatial.volumeCenter == null ? null : w.row.spatial.volumeCenter / atr));
      let terr;
      const tText = `previous ${label} territory intact`;
      if (!exp || exp.direction !== dir) terr = cond("territory", tText, "NA", null);
      else if (exp.retention >= cfg.retainMin) terr = cond("territory", tText, "MATCH", exp.retention);
      else if (exp.retention <= 0) terr = cond("territory", tText, "CONTRA", exp.retention);
      else terr = cond("territory", tText, "NEUTRAL", exp.retention);
      const eText = dir > 0 ? "positive effort stable or decreasing" : "selling effort stable or decreasing";
      return [
        slopeCond("progress", `${dir > 0 ? "upward" : "downward"} progress increases`, prog, epsA, dir),
        effort == null ? cond("effort", eText, "NA", null) : cond("effort", eText, effort <= eps ? "MATCH" : "CONTRA", effort),
        slopeCond("migration", `volume centre migrates ${dir > 0 ? "up" : "down"}`, vc, epsA, dir),
        terr
      ];
    }
    case "G": {
      const effort = slope(scaled((r) => Math.abs(r.delta)));
      const tests = boundaryTests(win, cfg);
      const minTests = Math.max(2, Math.ceil(win.length * 0.3));
      const testCond = tests == null ? cond("tests", "price repeatedly tests the same boundary", "NA", null) : cond("tests", `price repeatedly tests the ${tests.side === 1 ? "high" : "low"} boundary`, tests.count >= minTests ? "MATCH" : "NEUTRAL", tests.count);
      let accept;
      const aText = "closes fail to establish new territory";
      if (tests == null) accept = cond("acceptance", aText, "NA", null);
      else if (tests.lastAccepted) accept = cond("acceptance", aText, "CONTRA", tests.acceptances);
      else if (tests.acceptances === 0) accept = cond("acceptance", aText, "MATCH", 0);
      else accept = cond("acceptance", aText, "NEUTRAL", tests.acceptances);
      return [
        slopeCond("effort", "aggressive effort increases", effort, eps, 1),
        testCond,
        accept,
        slopeCond("disagreement", "directional disagreement increases", slope(win.map((w) => w.row.totalDisagreementRatio)), eps, 1)
      ];
    }
    case "H": {
      const h = Math.floor(win.length / 2);
      const first = win.slice(0, h);
      const second = win.slice(h);
      const sAtr = (ws) => ws.map((w) => w.v.structuralResponse == null || w.row.atr == null ? null : w.v.structuralResponse / w.row.atr);
      const sumFirst = sAtr(first).filter(finite2).reduce((a, b) => a + b, 0);
      const d = Math.sign(sumFirst);
      if (!d || !first.length) {
        return [
          cond("effectiveness", "previous directional effectiveness deteriorates", "NA", null),
          cond("balance", "disagreement balance changes direction", "NA", null),
          cond("body", "body migration changes direction", "NA", null),
          cond("migration", "volume centre turns against the prior direction", "NA", null)
        ];
      }
      const eff1 = mean(sAtr(first).map((x) => x == null ? null : d * x));
      const eff2 = mean(sAtr(second).map((x) => x == null ? null : d * x));
      const effDiff = eff1 == null || eff2 == null ? null : eff2 - eff1;
      const flip = (a, b, minAbs = 0) => {
        if (a == null || b == null || Math.abs(a) <= minAbs || Math.abs(b) <= minAbs) return a == null || b == null ? "NA" : "NEUTRAL";
        return Math.sign(a) !== Math.sign(b) ? "MATCH" : "CONTRA";
      };
      const db1 = mean(first.map((w) => w.v.disagreementBalance));
      const db2 = mean(second.map((w) => w.v.disagreementBalance));
      const bm1 = mean(first.map((w) => w.v.bodyMigration));
      const bm2 = mean(second.map((w) => w.v.bodyMigration));
      const vm2 = mean(second.map((w) => w.v.volumeMigration));
      return [
        effDiff == null ? cond("effectiveness", "previous directional effectiveness deteriorates", "NA", null) : cond("effectiveness", "previous directional effectiveness deteriorates", effDiff < -epsA ? "MATCH" : effDiff > epsA ? "CONTRA" : "NEUTRAL", effDiff),
        cond("balance", "disagreement balance changes direction", flip(db1, db2, eps), db2),
        cond("body", "body migration changes direction", flip(bm1, bm2), bm2),
        vm2 == null ? cond("migration", "volume centre turns against the prior direction", "NA", null) : cond("migration", "volume centre turns against the prior direction", Math.sign(vm2) === -d ? "MATCH" : Math.sign(vm2) === d ? "CONTRA" : "NEUTRAL", vm2)
      ];
    }
    default:
      return [];
  }
}
function boundaryTests(win, cfg) {
  const atr = win[win.length - 1].row.atr;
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
  let side;
  if (hiCount !== loCount) side = hiCount > loCount ? 1 : -1;
  else side = hiTests.lastIndexOf(true) >= loTests.lastIndexOf(true) ? 1 : -1;
  let acceptances = 0;
  let lastAccepted = false;
  for (let k = 1; k < win.length; k++) {
    const before = win.slice(0, k);
    const accepted = side === 1 ? win[k].row.close > Math.max(...before.map((w) => w.row.high)) : win[k].row.close < Math.min(...before.map((w) => w.row.low));
    if (accepted) acceptances++;
    if (k === win.length - 1) lastAccepted = accepted;
  }
  return { side, count: side === 1 ? hiCount : loCount, acceptances, lastAccepted };
}
var STATE_RANK = {
  STRENGTHENING: 6,
  PERSISTENT: 5,
  REVERSING: 4,
  WEAKENING: 3,
  EMERGING: 2,
  ISOLATED: 1,
  CONFLICTING: 0,
  NONE: 0,
  INSUFFICIENT_DATA: 0
};
function vectorOf(row) {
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
    bodyMigration: row.structure.bodyMigration
  };
}
function sequentialContext(completed, i, prevSeq, config = {}) {
  const cfg = resolveMarketContextConfig(config);
  const row = completed[i];
  const vector = vectorOf(row);
  const features = {};
  const patterns = {};
  for (const id of PATTERN_IDS) {
    patterns[id] = { id, name: PATTERN_NAMES[id].name, windows: {}, windowAgreement: { full: 0, evaluated: 0 }, transition: "" };
  }
  for (const n of cfg.windows) {
    if (i + 1 < n) {
      features[n] = null;
      for (const id of PATTERN_IDS) {
        const prevW = prevSeq?.patterns[id]?.windows[n] ?? null;
        patterns[id].windows[n] = {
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
          previousState: prevW?.state ?? null
        };
      }
      continue;
    }
    const slice = completed.slice(i + 1 - n, i + 1);
    const win = slice.map((r) => ({ row: r, v: r === row ? vector : r.sequence?.vector ?? vectorOf(r) }));
    const fs = {};
    for (const f of CONTEXT_FEATURES) fs[f] = featureWindowStats(win.map((w) => w.v[f]));
    features[n] = fs;
    const validWindowCandles = win.filter((w) => w.row.atr != null && w.row.totalVolume > 0).length;
    for (const id of PATTERN_IDS) {
      const conditions = patternConditions(id, win, cfg);
      const matching = conditions.filter((c) => c.status === "MATCH").length;
      const contradicting = conditions.filter((c) => c.status === "CONTRA").length;
      const evaluable = conditions.filter((c) => c.status !== "NA").length;
      const marks = win.map((w, k) => {
        if (id !== "H") return candleMatches(id, w, cfg);
        const prevBm = k > 0 ? win[k - 1].v.bodyMigration : null;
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
        run
      };
      let state = classifyContextState(base, validWindowCandles, prevW, cfg.persistenceMin);
      if ((id === "C" || id === "D") && conditions[0]?.status === "CONTRA") {
        state = prevW && ACTIVE.includes(prevW.state) ? "REVERSING" : "NONE";
      }
      patterns[id].windows[n] = { ...base, state, previousState: prevW?.state ?? null };
      if (state !== "INSUFFICIENT_DATA") {
        patterns[id].windowAgreement.evaluated++;
        if (matching === evaluable && contradicting === 0 && evaluable >= 3) patterns[id].windowAgreement.full++;
      }
    }
  }
  let headline = null;
  let best = -1;
  for (const id of PATTERN_IDS) {
    const w = patterns[id].windows[cfg.primaryWindow];
    patterns[id].transition = `${w?.previousState ?? "\u2014"} \u2192 ${w?.state ?? "\u2014"}`;
    if (!w || STATE_RANK[w.state] === 0) continue;
    const score = STATE_RANK[w.state] * 100 + patterns[id].windowAgreement.full * 10 + (w.persistence ?? 0);
    if (score > best) {
      best = score;
      headline = { id, name: PATTERN_NAMES[id].name, short: PATTERN_NAMES[id].short, state: w.state };
    }
  }
  const active = (id) => ACTIVE.includes(patterns[id].windows[cfg.primaryWindow]?.state ?? "NONE");
  const context = (active("C") || active("E")) && (active("D") || active("F")) ? "CONFLICTING" : headline?.state ?? "NONE";
  return { vector, features, patterns, headline, context };
}
function isExpansionBar(bar, atr, cfg) {
  if (atr == null) return false;
  const body = Math.abs(bar.close - bar.open);
  return body > 0 && body >= cfg.expansionBodyAtr * atr && body >= minMove(atr, cfg);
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
function buildRow(bar, index, bars, provisional, carry, cfg, dis) {
  const atr = priorAtr(bars, index, cfg.atrLookback, cfg.minAtrBars);
  const prevRow = carry.prevRow;
  const delta = dis.candleDelta;
  const baseline = carry.absDeltas.slice(-cfg.effortLookback);
  const enough = baseline.length >= cfg.effortMinHistory;
  const spatial = spatialConcentration(dis, atr, prevRow?.spatial ?? null, cfg);
  const struct = structure(bar, carry.prevBar, atr);
  let previous = null;
  const pb = carry.prevBar;
  if (pb && Math.abs(pb.close - pb.open) >= Math.max(minMove(atr, cfg), Number.MIN_VALUE)) {
    previous = territoryRef("PREVIOUS", { time: pb.time, open: pb.open, close: pb.close }, bar.close, delta, null, baseline, enough, cfg);
  }
  let expansion = null;
  if (carry.expansion) {
    expansion = territoryRef("EXPANSION", carry.expansion, bar.close, delta, prevRow?.territory.expansion ?? null, baseline, enough, cfg);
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
    sequence: null
  };
}
function advance(carry, bar, row, cfg) {
  carry.prevRow = row;
  carry.prevBar = bar;
  if (row.isExpansion) carry.expansion = { time: bar.time, open: bar.open, close: bar.close };
  carry.absDeltas.push(Math.abs(row.delta));
  if (carry.absDeltas.length > cfg.effortLookback) carry.absDeltas.shift();
}
function withLive(bar, liveClose) {
  if (!finite2(liveClose)) return bar;
  return { ...bar, close: liveClose, high: Math.max(bar.high, liveClose), low: Math.min(bar.low, liveClose) };
}
function analyzeMarketContext(bars, options = {}) {
  return new MarketContextTracker(options.config).update(bars, options);
}
var MarketContextTracker = class {
  config;
  disConfig;
  frozen = /* @__PURE__ */ new Map();
  constructor(config = {}) {
    this.config = resolveMarketContextConfig(config);
    this.disConfig = resolveDisagreementConfig(this.config.disagreement);
  }
  update(bars, options = {}) {
    const cfg = this.config;
    const lastLive = !!options.lastIsLive && bars.length > 0;
    const out = [];
    const completed = [];
    let carry = { prevRow: null, prevBar: null, expansion: null, absDeltas: [] };
    let dirty = false;
    const seen = /* @__PURE__ */ new Set();
    for (let index = 0; index < bars.length; index++) {
      const provisional = lastLive && index === bars.length - 1;
      const raw = bars[index];
      if (provisional) {
        const bar = withLive(raw, options.liveClose);
        const dis2 = analyzeDisagreementCandle(bar, { index, provisional: true, config: this.disConfig });
        out.push(buildRow(bar, index, bars, true, carry, cfg, dis2));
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
      if (hit) dirty = true;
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
};
function cloneCarry(c) {
  return { prevRow: c.prevRow, prevBar: c.prevBar, expansion: c.expansion, absDeltas: [...c.absDeltas] };
}
function contextPanel(row, config = {}) {
  const cfg = resolveMarketContextConfig(config);
  const ref = row.territory.expansion ?? row.territory.previous;
  const db = row.disagreementBalance;
  const polarity = resolveDisagreementConfig(cfg.disagreement).polarityMinBalance;
  const head = row.sequence?.headline ?? null;
  const w = head ? row.sequence.patterns[head.id].windows[cfg.primaryWindow] : null;
  return {
    volumeMigration: row.spatial.volumeMigrationDir,
    territoryRetained: ref?.retention ?? null,
    territoryMethod: ref?.method ?? null,
    opposingEffort: ref?.opposingLevel ?? null,
    disagreement: db == null ? null : Math.abs(db) < polarity ? "BALANCED" : db > 0 ? "SELL" : "BUY",
    persistence: w ? { matching: w.matchingCandles, valid: w.validCandles } : null,
    context: row.provisional ? null : row.sequence?.context ?? "NONE",
    pattern: head?.short ?? null
  };
}
export {
  CONTEXT_FEATURES,
  MARKET_CONTEXT_DEFAULTS,
  MarketContextTracker,
  PATTERN_IDS,
  analyzeMarketContext,
  classifyContextState,
  contextPanel,
  featureWindowStats,
  resolveMarketContextConfig,
  sequentialContext,
  spatialConcentration,
  territoryRetention
};
