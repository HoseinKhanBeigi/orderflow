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

// src/footprint/cers.ts
var CERS_VERSION = "cers-v2";
var DEFAULT_CERS_CONFIG = {
  epsilon: 1e-12,
  atrLookback: 14,
  minAtrBars: 5,
  agreementNeutral: 0.02,
  flatEffort: 0.05,
  effortThreshold: 0.12,
  responseWeakThreshold: 0.08,
  locationLowerMax: 0.33,
  locationUpperMin: 0.67
};
function levelsOf(bar) {
  if (bar.levels instanceof Map) return [...bar.levels.values()];
  return Array.isArray(bar.levels) ? bar.levels : [];
}
function safeCenter(weights, prices) {
  let mass = 0;
  let sum = 0;
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i];
    if (!(w > 0) || !Number.isFinite(prices[i])) continue;
    mass += w;
    sum += prices[i] * w;
  }
  if (!(mass > 0)) return null;
  return sum / mass;
}
function compactLabelsForSpine(spine, config = DEFAULT_CERS_CONFIG) {
  const absPol = Math.abs(spine.polarity);
  const effort = absPol < config.effortThreshold ? "BALANCED" : spine.polarity > 0 ? "BUY" : "SELL";
  const internal = spine.internalResponse;
  const product = spine.polarity * internal;
  let response = "WEAK";
  if (absPol >= config.effortThreshold && Math.abs(internal) > config.epsilon && Math.abs(product) >= config.responseWeakThreshold) {
    response = product > 0 ? "WITH" : "AGAINST";
  } else if (absPol < config.effortThreshold || Math.abs(internal) <= config.epsilon) {
    response = "WEAK";
  } else {
    response = product > 0 ? "WITH" : "AGAINST";
  }
  let location = "MIDDLE";
  if (spine.effortCenter != null && spine.levels.length > 0) {
    const lo = spine.levels[0].price;
    const hi = spine.levels[spine.levels.length - 1].price;
    const span = hi - lo;
    if (span > config.epsilon) {
      const u = (spine.effortCenter - lo) / span;
      if (u <= config.locationLowerMax) location = "LOWER";
      else if (u >= config.locationUpperMin) location = "UPPER";
      else location = "MIDDLE";
    } else {
      location = "MIDDLE";
    }
  }
  return { effort, response, location };
}
function buildCandleSpine(bar, atrPrior, options = {}) {
  const config = { ...DEFAULT_CERS_CONFIG, ...options };
  const incomplete = !!options.incomplete;
  const eps = config.epsilon;
  const atr = atrPrior != null && atrPrior > 0 ? atrPrior : null;
  const close = Number(bar.close);
  const open = Number(bar.open);
  const previousClose = options.previousClose != null && Number.isFinite(options.previousClose) ? Number(options.previousClose) : null;
  const raw = levelsOf(bar).map((lv) => ({
    price: Number(lv.price),
    buy: Math.max(0, Number(lv.buy) || 0),
    sell: Math.max(0, Number(lv.sell) || 0)
  })).filter((lv) => Number.isFinite(lv.price) && (lv.buy > 0 || lv.sell > 0)).sort((a, b) => a.price - b.price);
  const totalVolume = raw.reduce((s, lv) => s + lv.buy + lv.sell, 0);
  const levels = raw.map((lv) => {
    const volume = lv.buy + lv.sell;
    const delta = lv.buy - lv.sell;
    const effort = delta / (volume + eps);
    const response = atr != null && Number.isFinite(close) ? (close - lv.price) / (atr + eps) : 0;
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
      responseKind: "candle-close-proxy",
      observed: volume > 0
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
    levels.map((l) => l.price)
  );
  const sellCenter = safeCenter(
    levels.map((l) => l.sell),
    levels.map((l) => l.price)
  );
  const volumeCenter = safeCenter(
    levels.map((l) => l.volume),
    levels.map((l) => l.price)
  );
  const effortCenter = safeCenter(
    levels.map((l) => Math.abs(l.delta)),
    levels.map((l) => l.price)
  );
  const separation = buyCenter != null && sellCenter != null ? buyCenter - sellCenter : null;
  const slopes = [];
  for (let i = 0; i < levels.length - 1; i++) {
    const dp = levels[i + 1].price - levels[i].price;
    if (!(Math.abs(dp) > eps)) {
      slopes.push(0);
      continue;
    }
    slopes.push((levels[i + 1].effort - levels[i].effort) / dp);
  }
  const curvatures = [];
  for (let i = 0; i < slopes.length - 1; i++) {
    const dp = levels[i + 1].price - levels[i].price;
    if (!(Math.abs(dp) > eps)) {
      curvatures.push(0);
      continue;
    }
    curvatures.push((slopes[i + 1] - slopes[i]) / dp);
  }
  const transitions = [];
  for (let i = 0; i < levels.length - 1; i++) {
    const a = levels[i].effort;
    const b = levels[i + 1].effort;
    if (Math.abs(a) < config.flatEffort || Math.abs(b) < config.flatEffort) continue;
    if (a * b < 0) transitions.push((levels[i].price + levels[i + 1].price) / 2);
  }
  const internalResponse = Number.isFinite(close) && Number.isFinite(open) ? close - open : 0;
  const structuralResponse = previousClose != null && Number.isFinite(close) ? close - previousClose : null;
  const draft = {
    polarity,
    internalResponse,
    effortCenter,
    levels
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
    labels
  };
}
function relativeEffortProfile(spine, samples = 16) {
  if (!spine.levels.length) return Array.from({ length: samples }, () => 0);
  const lo = spine.levels[0].price;
  const hi = spine.levels[spine.levels.length - 1].price;
  const span = hi - lo;
  const out = [];
  for (let s = 0; s < samples; s++) {
    const u = samples === 1 ? 0.5 : s / (samples - 1);
    const price = lo + u * (span || 0);
    let best = spine.levels[0];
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
function compareSpines(previous, current) {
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
  for (let i = 0; i < a.length; i++) shape += (a[i] - b[i]) ** 2;
  shape = Math.sqrt(shape / a.length);
  const mig = (from, to) => from != null && to != null ? to - from : null;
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
    separationChange: previous.separation != null && current.separation != null ? current.separation - previous.separation : null,
    absoluteEffortDrift: shared > 0 ? drift / shared : null,
    relativeShapeDistance: shape,
    sharedLevels: shared
  };
}
function annotateBarsWithCers(bars, options = {}) {
  const config = { ...DEFAULT_CERS_CONFIG, ...options };
  const lastIsLive = !!options.lastIsLive;
  const out = [];
  let previous = null;
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    const incomplete = lastIsLive && i === bars.length - 1;
    const atr = priorAtr(bars, i, config.atrLookback, config.minAtrBars);
    const previousClose = i > 0 ? Number(bars[i - 1].close) : null;
    const spine = buildCandleSpine(bar, atr, { ...config, incomplete, previousClose });
    const evolution = previous ? compareSpines(previous, spine) : null;
    out.push({ spine, evolution });
    if (!incomplete) previous = spine;
  }
  return out;
}
var CersEngine = class {
  constructor(config = DEFAULT_CERS_CONFIG) {
    this.config = config;
  }
  cache = /* @__PURE__ */ new Map();
  previousCompleted = null;
  signature(bar, incomplete, previousClose) {
    const levels = levelsOf(bar);
    let buy = 0;
    let sell = 0;
    for (const lv of levels) {
      buy += lv.buy;
      sell += lv.sell;
    }
    return `${incomplete ? 1 : 0}|${bar.open}|${bar.close}|${previousClose ?? "na"}|${buy}|${sell}|${levels.length}`;
  }
  compute(bars, options = {}) {
    const lastIsLive = !!options.lastIsLive;
    const out = [];
    this.previousCompleted = null;
    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i];
      const incomplete = lastIsLive && i === bars.length - 1;
      const atr = priorAtr(bars, i, this.config.atrLookback, this.config.minAtrBars);
      const previousClose = i > 0 ? Number(bars[i - 1].close) : null;
      const key = this.signature(bar, incomplete, previousClose);
      let spine;
      if (!incomplete) {
        const hit = this.cache.get(bar.time);
        if (hit && hit.key === key) spine = hit.spine;
        else {
          spine = buildCandleSpine(bar, atr, {
            ...this.config,
            incomplete: false,
            previousClose
          });
          this.cache.set(bar.time, { key, spine });
        }
      } else {
        spine = buildCandleSpine(bar, atr, {
          ...this.config,
          incomplete: true,
          previousClose
        });
      }
      const evolution = this.previousCompleted ? compareSpines(this.previousCompleted, spine) : null;
      out.push({ spine, evolution });
      if (!incomplete) this.previousCompleted = spine;
    }
    if (this.cache.size > 4e3) {
      const keep = new Set(bars.slice(-2e3).map((b) => b.time));
      for (const time of this.cache.keys()) {
        if (!keep.has(time)) this.cache.delete(time);
      }
    }
    return out;
  }
};
function agreementColor(agreement, neutral = DEFAULT_CERS_CONFIG.agreementNeutral) {
  if (agreement > neutral) return "agree";
  if (agreement < -neutral) return "disagree";
  return "neutral";
}
function cersLevelTip(level, spine) {
  return [
    `CERS @ ${level.price}`,
    `Ask ${level.buy.toFixed(0)}  Bid ${level.sell.toFixed(0)}  V ${level.volume.toFixed(0)}`,
    `\u0394 ${level.delta >= 0 ? "+" : ""}${level.delta.toFixed(0)}  Effort ${level.effort.toFixed(3)}`,
    `Response ${level.response.toFixed(3)} (${level.responseKind})`,
    `Agreement ${level.agreement.toFixed(3)}  V\xD7G ${level.weightedAgreement.toFixed(2)}`,
    spine.incomplete ? "Developing candle (provisional)" : "Completed candle",
    "Response = (Close \u2212 level) / prior ATR \u2014 not absorption proof."
  ].join("\n");
}
function cersSpineTip(spine, evolution) {
  const lines = [
    "Candle Effort\u2013Response Spine",
    spine.incomplete ? "Developing (provisional)" : "Completed",
    `EFFORT: ${spine.labels.effort}`,
    `RESPONSE: ${spine.labels.response}`,
    `LOCATION: ${spine.labels.location}`,
    `Polarity ${spine.polarity.toFixed(3)}`,
    `SpineAgreement ${spine.spineAgreement.toFixed(4)}`,
    `Tension ${spine.tension.toFixed(4)}  Strength \u03A3|\u0394| ${spine.strength.toFixed(0)}`,
    `InternalResponse Close\u2212Open ${spine.internalResponse.toFixed(4)}`,
    `StructuralResponse Close\u2212Prev ${spine.structuralResponse?.toFixed(4) ?? "\u2014"}`,
    `EffCtr ${spine.effortCenter?.toFixed(4) ?? "\u2014"}  VolCtr ${spine.volumeCenter?.toFixed(4) ?? "\u2014"}`,
    `BuyCtr ${spine.buyCenter?.toFixed(4) ?? "\u2014"}  SellCtr ${spine.sellCenter?.toFixed(4) ?? "\u2014"}`
  ];
  if (evolution) {
    lines.push(
      "",
      "vs previous spine",
      `\u0394 polarity ${evolution.polarityChange.toFixed(3)}`,
      `\u0394 spine agreement ${evolution.spineAgreementChange.toFixed(4)}`,
      `\u0394 tension ${evolution.tensionChange.toFixed(4)}`,
      `effort center migrate ${evolution.effortCenterMigration?.toFixed(4) ?? "\u2014"}`,
      `abs effort drift ${evolution.absoluteEffortDrift?.toFixed(3) ?? "\u2014"}`,
      `rel shape dist ${evolution.relativeShapeDistance?.toFixed(3) ?? "\u2014"}`
    );
  }
  return lines.join("\n");
}
function spinesFromFootprintBars(bars, options = {}) {
  return annotateBarsWithCers(bars, options);
}
export {
  CERS_VERSION,
  CersEngine,
  DEFAULT_CERS_CONFIG,
  agreementColor,
  annotateBarsWithCers,
  buildCandleSpine,
  cersLevelTip,
  cersSpineTip,
  compactLabelsForSpine,
  compareSpines,
  spinesFromFootprintBars
};
