// src/hserm/config.ts
var HSERM_LOOKBACKS = [3, 5, 10, 20, 50];
var DEFAULT_HSERM_CONFIG = {
  epsilon: 1e-12,
  atrLookback: 14,
  minAtrBars: 5,
  lookback: 10,
  lookbacks: HSERM_LOOKBACKS,
  effortWeight: 1,
  responseWeight: 1,
  flatEffort: 0.05,
  weakResponseAtr: 0.1,
  strongEffort: 0.25,
  neutralAtrThreshold: 0.15,
  target: "structural",
  neighbors: 25,
  minSimilarity: 0.05,
  minSimilarityMass: 0.25,
  kernel: "rbf",
  polynomialDegree: 2,
  polynomialC: 1,
  polynomialGamma: 1,
  rbfGamma: null,
  temporalDecay: 0.15,
  ridgeLambda: 1,
  expectedResponseLambda: 1,
  includeMagnitude: true,
  retrievalMode: "kernel",
  minTrain: 160,
  walkStep: 40,
  evalStride: 2,
  embargo: null,
  maxHistory: 1200,
  randomSeed: 7,
  spatialHalfWidth: 8,
  calibrationBins: 10,
  logisticSteps: 180,
  logisticRate: 0.15
};
function mergeHsermConfig(partial = {}) {
  return { ...DEFAULT_HSERM_CONFIG, ...partial };
}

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

// src/hserm/effort-response.ts
function atrKnownAtClose(bars, index, lookback, minBars) {
  if (index < 0 || index >= bars.length) return null;
  const start = Math.max(1, index + 1 - lookback);
  let sum = 0;
  let n = 0;
  for (let i = start; i <= index; i++) {
    const prevClose = bars[i - 1]?.close ?? null;
    const tr = trueRange(bars[i].high, bars[i].low, prevClose);
    if (tr == null || !Number.isFinite(tr)) continue;
    sum += tr;
    n += 1;
  }
  if (n < minBars) return null;
  const atr = sum / n;
  if (!(atr > 0) || !Number.isFinite(atr)) return null;
  return atr;
}
function classifyHypothesis(effort, response, config) {
  const absE = Math.abs(effort);
  const absR = Math.abs(response);
  if (absE >= config.flatEffort && effort * response < 0) return "OPPOSITE_DIRECTION";
  if (absE >= config.strongEffort && absR <= config.weakResponseAtr) return "STRONG_EFFORT_WEAK_RESPONSE";
  if (absE < config.flatEffort && absR > config.weakResponseAtr * 3) return "WEAK_EFFORT_STRONG_RESPONSE";
  if (effort >= config.strongEffort && response > config.weakResponseAtr) return "EFFECTIVE_BUYING";
  if (effort <= -config.strongEffort && response < -config.weakResponseAtr) return "EFFECTIVE_SELLING";
  if (effort >= config.flatEffort && response <= config.weakResponseAtr) return "INEFFECTIVE_BUYING";
  if (effort <= -config.flatEffort && response >= -config.weakResponseAtr) return "INEFFECTIVE_SELLING";
  return "NEUTRAL";
}
function retentionOf(internal, structural, floor) {
  if (!Number.isFinite(internal) || !Number.isFinite(structural)) return null;
  const denom = Math.abs(internal) < floor ? Math.sign(internal || 1) * floor : internal;
  const value = structural / denom;
  return Number.isFinite(value) ? value : null;
}
var EffortResponseEncoder = class {
  constructor(config = DEFAULT_HSERM_CONFIG) {
    this.config = config;
  }
  encode(data) {
    const bars = Array.isArray(data) ? data : data.bars;
    return bars.map((_, index) => this.encodeIndex(bars, index));
  }
  encodeIndex(bars, index) {
    const bar = bars[index];
    const cfg = this.config;
    const buy = bar.totalBuy;
    const sell = bar.totalSell;
    const delta = buy - sell;
    const volume = buy + sell;
    const effort = delta / (volume + cfg.epsilon);
    const internal = bar.close - bar.open;
    const prev = bars[index - 1];
    const structural = prev ? bar.close - prev.close : Number.NaN;
    const atr = priorAtr(bars, index, cfg.atrLookback, cfg.minAtrBars);
    const known = atrKnownAtClose(bars, index, cfg.atrLookback, cfg.minAtrBars);
    const valid = atr != null && Number.isFinite(effort);
    const response = valid ? internal / (atr + cfg.epsilon) : Number.NaN;
    const structuralAtr = valid && Number.isFinite(structural) ? structural / (atr + cfg.epsilon) : Number.NaN;
    const signed = Math.abs(effort) < cfg.flatEffort ? 0 : Math.sign(effort);
    return {
      index,
      time: bar.time,
      aggressiveBuy: buy,
      aggressiveSell: sell,
      delta,
      absDelta: Math.abs(delta),
      volume,
      effort,
      response,
      internalResponse: internal,
      structuralResponse: structural,
      structuralResponseAtr: structuralAtr,
      atrPrior: atr ?? Number.NaN,
      atrKnown: known ?? Number.NaN,
      magnitude: valid ? Math.hypot(effort, response) : Number.NaN,
      angle: valid ? Math.atan2(response, effort) : Number.NaN,
      effectiveness: valid ? signed * response : Number.NaN,
      retention: retentionOf(internal, structural, cfg.epsilon * 1e6 + 1e-9),
      hypothesis: valid ? classifyHypothesis(effort, response, cfg) : "NEUTRAL",
      valid
    };
  }
  /** Encode one newly completed candle. `history` is prior completed bars only. */
  encodeCompleted(history, bar) {
    return this.encodeIndex([...history, bar], history.length);
  }
};

// src/hserm/linalg.ts
function zeros(n, m = n) {
  return Array.from({ length: n }, () => Array(m).fill(0));
}
function identity(n) {
  const out = zeros(n);
  for (let i = 0; i < n; i++) out[i][i] = 1;
  return out;
}
function cloneMatrix(a) {
  return a.map((row) => row.slice());
}
function transpose(a) {
  const rows = a.length;
  const cols = a[0]?.length ?? 0;
  const out = zeros(cols, rows);
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) out[j][i] = a[i][j];
  }
  return out;
}
function matmul(a, b) {
  const n = a.length;
  const k = a[0]?.length ?? 0;
  const m = b[0]?.length ?? 0;
  const out = zeros(n, m);
  for (let i = 0; i < n; i++) {
    for (let p = 0; p < k; p++) {
      const aip = a[i][p];
      if (aip === 0) continue;
      for (let j = 0; j < m; j++) out[i][j] += aip * b[p][j];
    }
  }
  return out;
}
function matvec(a, x) {
  return a.map((row) => row.reduce((sum, value, j) => sum + value * (x[j] ?? 0), 0));
}
function dot(a, b) {
  const n = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += (a[i] ?? 0) * (b[i] ?? 0);
  return sum;
}
function norm(a) {
  return Math.sqrt(Math.max(0, dot(a, a)));
}
function median(values) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
function wrapAngle(delta) {
  let value = delta;
  while (value > Math.PI) value -= 2 * Math.PI;
  while (value < -Math.PI) value += 2 * Math.PI;
  return value;
}
function solveMany(aInput, bInput) {
  const n = aInput.length;
  const m = bInput[0]?.length ?? 0;
  const a = cloneMatrix(aInput);
  const b = cloneMatrix(bInput);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let best = Math.abs(a[col][col]);
    for (let row = col + 1; row < n; row++) {
      const value = Math.abs(a[row][col]);
      if (value > best) {
        best = value;
        pivot = row;
      }
    }
    if (best < 1e-14) a[col][col] += 1e-10;
    if (pivot !== col) {
      const tmpA = a[col];
      a[col] = a[pivot];
      a[pivot] = tmpA;
      const tmpB = b[col];
      b[col] = b[pivot];
      b[pivot] = tmpB;
    }
    const diag = a[col][col];
    for (let row = col + 1; row < n; row++) {
      const factor = a[row][col] / diag;
      a[row][col] = 0;
      for (let j = col + 1; j < n; j++) a[row][j] -= factor * a[col][j];
      for (let j = 0; j < m; j++) b[row][j] -= factor * b[col][j];
    }
  }
  const x = zeros(n, m);
  for (let col = n - 1; col >= 0; col--) {
    const diag = a[col][col];
    for (let j = 0; j < m; j++) {
      let sum = b[col][j];
      for (let k = col + 1; k < n; k++) sum -= a[col][k] * x[k][j];
      x[col][j] = Math.abs(diag) < 1e-14 ? 0 : sum / diag;
    }
  }
  return x;
}
function solve(a, b) {
  const rhs = b.map((value) => [value]);
  return solveMany(a, rhs).map((row) => row[0]);
}
function invert(a) {
  return solveMany(a, identity(a.length));
}
function ridgeFit(x, y, lambda, penalizeIntercept = true) {
  const n = x.length;
  const p = x[0]?.length ?? 0;
  if (!n || !p) return Array(p).fill(0);
  const xtx = zeros(p);
  const xty = Array(p).fill(0);
  for (let i = 0; i < n; i++) {
    const row = x[i];
    for (let a = 0; a < p; a++) {
      xty[a] += row[a] * (y[i] ?? 0);
      for (let b = 0; b < p; b++) xtx[a][b] += row[a] * row[b];
    }
  }
  for (let a = 0; a < p; a++) {
    if (!penalizeIntercept && a === 0) continue;
    xtx[a][a] += lambda;
  }
  return solve(xtx, xty);
}
function ridgePredict(beta, x) {
  return dot(beta, x);
}
function ridgeOperator(columnsX, columnsY, lambda) {
  const dim = columnsX[0]?.length ?? 0;
  const samples = columnsX.length;
  if (!dim || !samples) return zeros(dim);
  const gram = zeros(dim);
  const cross = zeros(dim);
  for (let s = 0; s < samples; s++) {
    const x = columnsX[s];
    const y = columnsY[s];
    for (let i = 0; i < dim; i++) {
      for (let j = 0; j < dim; j++) {
        gram[i][j] += x[i] * x[j];
        cross[i][j] += y[i] * x[j];
      }
    }
  }
  for (let i = 0; i < dim; i++) gram[i][i] += lambda;
  const solved = solveMany(transpose(gram), transpose(cross));
  return transpose(solved);
}
function symmetricEigen(input) {
  const n = input.length;
  const a = cloneMatrix(input);
  const v = identity(n);
  const maxIter = Math.max(40, n * n * 8);
  for (let iter = 0; iter < maxIter; iter++) {
    let p = 0;
    let q = 1;
    let max = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const value = Math.abs(a[i][j]);
        if (value > max) {
          max = value;
          p = i;
          q = j;
        }
      }
    }
    if (max < 1e-12 || n < 2) break;
    const app = a[p][p];
    const aqq = a[q][q];
    const apq = a[p][q];
    const tau = (aqq - app) / (2 * apq);
    const t = Math.sign(tau || 1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;
    for (let k = 0; k < n; k++) {
      if (k === p || k === q) continue;
      const akp = a[k][p];
      const akq = a[k][q];
      a[k][p] = a[p][k] = c * akp - s * akq;
      a[k][q] = a[q][k] = s * akp + c * akq;
    }
    a[p][p] = app - t * apq;
    a[q][q] = aqq + t * apq;
    a[p][q] = a[q][p] = 0;
    for (let k = 0; k < n; k++) {
      const vkp = v[k][p];
      const vkq = v[k][q];
      v[k][p] = c * vkp - s * vkq;
      v[k][q] = s * vkp + c * vkq;
    }
  }
  const values = Array.from({ length: n }, (_, i) => a[i][i]);
  const order = values.map((value, index) => ({ value, index })).sort((a0, b0) => b0.value - a0.value);
  return {
    values: order.map((item) => item.value),
    vectors: Array.from({ length: n }, (_, row) => order.map((item) => v[row][item.index]))
  };
}
function hessenberg(input) {
  const n = input.length;
  const h = cloneMatrix(input);
  for (let k = 0; k < n - 2; k++) {
    let normSq = 0;
    for (let i = k + 1; i < n; i++) normSq += h[i][k] * h[i][k];
    const normX = Math.sqrt(normSq);
    if (normX < 1e-14) continue;
    const sign = h[k + 1][k] >= 0 ? 1 : -1;
    const u = Array(n).fill(0);
    u[k + 1] = h[k + 1][k] + sign * normX;
    for (let i = k + 2; i < n; i++) u[i] = h[i][k];
    let uNorm = 0;
    for (let i = k + 1; i < n; i++) uNorm += u[i] * u[i];
    if (uNorm < 1e-18) continue;
    for (let j = k; j < n; j++) {
      let dotU = 0;
      for (let i = k + 1; i < n; i++) dotU += u[i] * h[i][j];
      const scale = 2 * dotU / uNorm;
      for (let i = k + 1; i < n; i++) h[i][j] -= scale * u[i];
    }
    for (let i = 0; i < n; i++) {
      let dotU = 0;
      for (let j = k + 1; j < n; j++) dotU += h[i][j] * u[j];
      const scale = 2 * dotU / uNorm;
      for (let j = k + 1; j < n; j++) h[i][j] -= scale * u[j];
    }
  }
  return h;
}
function qrStep(h, n, shift) {
  const cs = Array(n).fill(0);
  const sn = Array(n).fill(0);
  for (let i = 0; i < n; i++) h[i][i] -= shift;
  for (let k = 0; k < n - 1; k++) {
    const a = h[k][k];
    const b = h[k + 1][k];
    const r = Math.hypot(a, b) || 1e-18;
    cs[k] = a / r;
    sn[k] = b / r;
    for (let j = k; j < n; j++) {
      const hjk = h[k][j];
      const hj1 = h[k + 1][j];
      h[k][j] = cs[k] * hjk + sn[k] * hj1;
      h[k + 1][j] = -sn[k] * hjk + cs[k] * hj1;
    }
  }
  for (let k = 0; k < n - 1; k++) {
    for (let i = 0; i <= Math.min(n - 1, k + 2); i++) {
      const hik = h[i][k];
      const hik1 = h[i][k + 1];
      h[i][k] = cs[k] * hik + sn[k] * hik1;
      h[i][k + 1] = -sn[k] * hik + cs[k] * hik1;
    }
  }
  for (let i = 0; i < n; i++) h[i][i] += shift;
  for (let i = 2; i < n; i++) {
    for (let j = 0; j < i - 1; j++) h[i][j] = 0;
  }
}
function eigenvalues(input) {
  const n = input.length;
  if (n === 0) return [];
  if (n === 1) return [{ re: input[0][0], im: 0 }];
  const h = hessenberg(input);
  const out = [];
  let m = n;
  let guard = 0;
  const limit = 80 * n + 40;
  while (m > 0 && guard < limit) {
    guard += 1;
    if (m === 1) {
      out.push({ re: h[0][0], im: 0 });
      break;
    }
    const sub = Math.abs(h[m - 1][m - 2]);
    const scale = Math.abs(h[m - 1][m - 1]) + Math.abs(h[m - 2][m - 2]) + 1e-15;
    if (sub <= 1e-10 * scale) {
      out.push({ re: h[m - 1][m - 1], im: 0 });
      m -= 1;
      continue;
    }
    if (m === 2 || m > 2 && Math.abs(h[m - 2][m - 3]) <= 1e-10 * scale && guard > 8) {
      const a = h[m - 2][m - 2];
      const b = h[m - 2][m - 1];
      const c = h[m - 1][m - 2];
      const d = h[m - 1][m - 1];
      const trace = a + d;
      const det = a * d - b * c;
      const disc = trace * trace - 4 * det;
      if (disc >= 0) {
        const root = Math.sqrt(disc);
        out.push({ re: (trace + root) / 2, im: 0 });
        out.push({ re: (trace - root) / 2, im: 0 });
      } else {
        const root = Math.sqrt(-disc) / 2;
        out.push({ re: trace / 2, im: root });
        out.push({ re: trace / 2, im: -root });
      }
      m -= 2;
      if (m === 2 && guard > 8) {
      }
      continue;
    }
    const p = m - 1;
    const q = m - 2;
    const shift = h[p][p];
    qrStep(h, m, shift);
    void q;
  }
  while (out.length < n && m > 0) {
    out.push({ re: h[m - 1][m - 1], im: 0 });
    m -= 1;
  }
  return out;
}
function columnMeans(rows) {
  const p = rows[0]?.length ?? 0;
  const out = Array(p).fill(0);
  if (!rows.length) return out;
  for (const row of rows) for (let j = 0; j < p; j++) out[j] += row[j] ?? 0;
  for (let j = 0; j < p; j++) out[j] /= rows.length;
  return out;
}
function columnStd(rows, means) {
  const p = means.length;
  const out = Array(p).fill(0);
  if (rows.length < 2) return out.map(() => 1);
  for (const row of rows) {
    for (let j = 0; j < p; j++) {
      const d = (row[j] ?? 0) - means[j];
      out[j] += d * d;
    }
  }
  for (let j = 0; j < p; j++) out[j] = Math.sqrt(out[j] / (rows.length - 1)) || 1;
  return out;
}
function standardizeRow(row, means, stds) {
  return row.map((value, j) => (value - (means[j] ?? 0)) / (stds[j] || 1));
}
function softmax(logits) {
  const max = Math.max(...logits);
  const exps = logits.map((value) => Math.exp(value - max));
  const sum = exps.reduce((s, v) => s + v, 0) || 1;
  return exps.map((value) => value / sum);
}
function normalCdf(x) {
  const z = x / Math.SQRT2;
  const sign = z < 0 ? -1 : 1;
  const ax = Math.abs(z);
  const t = 1 / (1 + 0.3275911 * ax);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return 0.5 * (1 + sign * erf);
}

// src/hserm/expected-response.ts
function contextFeatures(series, index, lookback) {
  const point = series[index];
  if (!point?.valid) return null;
  const from = Math.max(0, index - lookback);
  let sumE = 0;
  let sumR = 0;
  let sumS = 0;
  let n = 0;
  for (let i = from; i < index; i++) {
    const prev = series[i];
    if (!prev?.valid) continue;
    sumE += prev.effort;
    sumR += prev.response;
    sumS += Number.isFinite(prev.structuralResponseAtr) ? prev.structuralResponseAtr : 0;
    n += 1;
  }
  const meanE = n ? sumE / n : 0;
  const meanR = n ? sumR / n : 0;
  const meanS = n ? sumS / n : 0;
  return [1, point.effort, Math.abs(point.effort), Math.log1p(point.volume), meanE, meanR, meanS];
}
function fitExpectedResponse(series, trainIndices2, config = DEFAULT_HSERM_CONFIG) {
  const rows = [];
  const y = [];
  for (const index of trainIndices2) {
    const features = contextFeatures(series, index, config.lookback);
    const response = series[index]?.response;
    if (!features || response == null || !Number.isFinite(response)) continue;
    rows.push(features);
    y.push(response);
  }
  if (rows.length < 8) return { beta: [0, 0, 0, 0, 0, 0, 0], fitted: false };
  return { beta: ridgeFit(rows, y, config.expectedResponseLambda, false), fitted: true };
}
function expectedResponseAt(series, index, model, config = DEFAULT_HSERM_CONFIG) {
  if (!model.fitted) return 0;
  const features = contextFeatures(series, index, config.lookback);
  if (!features) return 0;
  return ridgePredict(model.beta, features);
}
function unexpectedResponseAt(series, index, model, config = DEFAULT_HSERM_CONFIG) {
  const response = series[index]?.response;
  if (response == null || !Number.isFinite(response)) return 0;
  return response - expectedResponseAt(series, index, model, config);
}

// src/hserm/kernels.ts
function squaredDistance(a, b) {
  const n = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    sum += d * d;
  }
  return sum;
}
function temporallyScale(vector, lookback, decay, pairWidth = 2) {
  const out = Array.from({ length: vector.length }, (_, i) => vector[i] ?? 0);
  const pairs = Math.min(lookback, Math.floor(vector.length / pairWidth));
  for (let k = 0; k < pairs; k++) {
    const weight = Math.sqrt(Math.exp(-decay * (lookback - 1 - k)));
    for (let p = 0; p < pairWidth; p++) {
      const idx = k * pairWidth + p;
      if (idx < out.length) out[idx] *= weight;
    }
  }
  return out;
}
function medianGamma(rows, sample = 80) {
  if (rows.length < 2) return 1;
  const step = Math.max(1, Math.floor(rows.length / sample));
  const picked = [];
  for (let i = 0; i < rows.length; i += step) picked.push(rows[i]);
  const distances = [];
  for (let i = 0; i < picked.length; i++) {
    for (let j = i + 1; j < picked.length; j++) distances.push(squaredDistance(picked[i], picked[j]));
  }
  const med = median(distances.filter((value) => value > 0));
  if (!(med > 0)) return 1;
  return 1 / (2 * med);
}
var KernelSimilarity = class {
  constructor(config = DEFAULT_HSERM_CONFIG, options = {}, gamma) {
    this.config = config;
    this.name = options.name ?? config.kernel;
    this.gamma = gamma ?? options.gamma ?? config.rbfGamma ?? 1;
    this.degree = Math.max(1, Math.floor(options.degree ?? config.polynomialDegree));
    this.c = Math.max(0, options.c ?? config.polynomialC);
    this.decay = options.temporalDecay ?? config.temporalDecay;
    this.lookback = options.lookback ?? config.lookback;
  }
  gamma;
  name;
  degree;
  c;
  decay;
  lookback;
  prepare(vector) {
    if (this.name !== "temporal") return Array.from({ length: vector.length }, (_, i) => vector[i] ?? 0);
    return temporallyScale(vector, this.lookback, this.decay, 2);
  }
  similarity(a, b) {
    const x = this.prepare(a);
    const y = this.prepare(b);
    if (this.name === "linear") return dot(x, y);
    if (this.name === "polynomial") {
      const base = this.config.polynomialGamma * dot(x, y) + this.c;
      return base ** this.degree;
    }
    if (this.name === "temporal") {
      return Math.exp(-this.gamma * squaredDistance(x, y));
    }
    return Math.exp(-this.gamma * squaredDistance(x, y));
  }
  /** Nonnegative weight used for probability aggregation. */
  weight(a, b) {
    const value = this.similarity(a, b);
    if (this.name === "linear" || this.name === "polynomial") return Math.max(0, value);
    return Math.max(0, value);
  }
  gram(rows) {
    return rows.map((row) => rows.map((other) => this.similarity(row, other)));
  }
};

// src/hserm/targets.ts
function classifyDisplacement(displacement, atr, threshold) {
  const band = threshold * atr;
  if (displacement > band) return "UP";
  if (displacement < -band) return "DOWN";
  return "NEUTRAL";
}
function labelAt(bars, series, index, config = DEFAULT_HSERM_CONFIG) {
  const next = bars[index + 1];
  const current = bars[index];
  const point = series[index];
  if (!next || !current || !point || !Number.isFinite(point.atrKnown) || point.atrKnown <= 0) return null;
  const displacement = config.target === "internal" ? next.close - next.open : next.close - current.close;
  return {
    index,
    label: classifyDisplacement(displacement, point.atrKnown, config.neutralAtrThreshold),
    displacement,
    atr: point.atrKnown,
    kind: config.target
  };
}
function classIndex(label) {
  if (label === "DOWN") return 0;
  if (label === "NEUTRAL") return 1;
  return 2;
}

// src/hserm/evolution.ts
function modeKind(value) {
  const magnitude = Math.hypot(value.re, value.im);
  if (Math.abs(value.im) > 1e-3) return "oscillatory";
  if (magnitude > 1.05) return "expanding";
  if (magnitude < 0.95) return "decaying";
  return "persistent";
}
function describeModes(values) {
  return values.map((eigenvalue) => ({
    eigenvalue,
    magnitude: Math.hypot(eigenvalue.re, eigenvalue.im),
    kind: modeKind(eigenvalue)
  }));
}
function columnsFromStates(states, indices) {
  return indices.map((index) => states[index].vector.slice());
}
function dynamicModeDecomposition(current, next, rank = 6) {
  if (!current.length) return { operator: [], eigenvalues: [] };
  const dim = current[0].length;
  const samples = current.length;
  const gram = zeros(dim);
  for (let s = 0; s < samples; s++) {
    for (let i = 0; i < dim; i++) {
      for (let j = 0; j < dim; j++) gram[i][j] += current[s][i] * current[s][j];
    }
  }
  const eigen = symmetricEigen(gram);
  const r = Math.max(1, Math.min(rank, dim, samples));
  const modes = eigen.values.slice(0, r).map((value, col) => ({
    sigma: Math.sqrt(Math.max(value, 0)),
    vector: eigen.vectors.map((row) => row[col] ?? 0)
  })).filter((mode) => mode.sigma > 1e-8);
  const reduced = zeros(modes.length);
  for (let a = 0; a < modes.length; a++) {
    for (let b = 0; b < modes.length; b++) {
      let sum = 0;
      for (let s = 0; s < samples; s++) {
        let left = 0;
        let right = 0;
        for (let i = 0; i < dim; i++) {
          left += modes[a].vector[i] * next[s][i];
          right += modes[b].vector[i] * current[s][i];
        }
        sum += left * right;
      }
      reduced[a][b] = sum / (modes[b].sigma * modes[b].sigma * Math.max(1, samples));
    }
  }
  return { operator: reduced, eigenvalues: eigenvalues(reduced) };
}
function dictionary(vector) {
  const clipped = vector.slice(0, 8);
  const out = [1, ...clipped];
  for (const value of clipped) out.push(value * value);
  return out;
}
function extendedDmd(current, next, lambda) {
  const x = current.map(dictionary);
  const y = next.map(dictionary);
  const operator = ridgeOperator(x, y, lambda);
  return { operator, eigenvalues: eigenvalues(operator) };
}
function kernelKoopman(current, next, lambda, cap = 48) {
  const n = Math.min(cap, current.length);
  const x = current.slice(-n);
  const y = next.slice(-n);
  if (x.length < 3) return { operator: [], eigenvalues: [] };
  const kernel = new KernelSimilarity(DEFAULT_HSERM_CONFIG, { name: "rbf" }, medianGamma(x));
  const gram = kernel.gram(x);
  for (let i = 0; i < gram.length; i++) gram[i][i] += lambda;
  const cross = x.map((row, i) => y.map((other) => kernel.similarity(row, other)));
  void iGuard(cross);
  const inv = invert(gram);
  const operator = matmul(inv, transpose(cross));
  return { operator, eigenvalues: eigenvalues(operator) };
}
function iGuard(matrix) {
  return matrix.length;
}
var EvolutionOperator = class {
  constructor(config = DEFAULT_HSERM_CONFIG) {
    this.config = config;
  }
  fitState = null;
  get fit() {
    return this.fitState;
  }
  /**
   * Fit Ψ(t+1) ≈ U Ψ(t) with ridge regularization.
   * U is not constrained to be unitary.
   */
  fitTransitions(states, indices, displacements) {
    const current = [];
    const next = [];
    const rows = [];
    const targets = [];
    for (let k = 0; k < indices.length; k++) {
      const index = indices[k];
      const state = states[index];
      const successor = states[index + 1];
      if (!state?.valid || !successor?.valid) continue;
      current.push(state.vector);
      next.push(successor.vector);
      rows.push([1, ...state.vector]);
      targets.push(displacements[k] ?? 0);
    }
    const operator = current.length ? ridgeOperator(current, next, this.config.ridgeLambda) : [];
    let residual = 0;
    let count = 0;
    for (let s = 0; s < current.length; s++) {
      const predicted = matvec(operator, current[s]);
      for (let i = 0; i < predicted.length; i++) {
        residual += (predicted[i] - next[s][i]) ** 2;
        count += 1;
      }
    }
    const displacementBeta = rows.length >= 4 ? ridgeFit(rows, targets, this.config.ridgeLambda, false) : [0];
    const spectrum = operator.length ? eigenvalues(operator) : [];
    this.fitState = {
      operator,
      unitary: false,
      residualScale: count ? Math.sqrt(residual / count) : 1,
      displacementBeta,
      modes: describeModes(spectrum)
    };
    return this.fitState;
  }
  predictState(vector) {
    if (!this.fitState?.operator.length) return vector.slice();
    return matvec(this.fitState.operator, vector);
  }
  predictDisplacement(vector) {
    const beta = this.fitState?.displacementBeta ?? [0];
    const row = [1, ...vector];
    let sum = 0;
    for (let i = 0; i < beta.length; i++) sum += (beta[i] ?? 0) * (row[i] ?? 0);
    return sum;
  }
  probabilities(vector, atr) {
    const expected = this.predictDisplacement(vector);
    const scale = Math.max(1e-6, (this.fitState?.residualScale ?? 1) * Math.max(atr, 1e-6));
    const band = this.config.neutralAtrThreshold * atr;
    const up = 1 - normalCdf((band - expected) / scale);
    const down = normalCdf((-band - expected) / scale);
    const neutral = Math.max(0, 1 - up - down);
    const sum = up + down + neutral || 1;
    return {
      probabilities: { down: down / sum, neutral: neutral / sum, up: up / sum },
      expected
    };
  }
  analyze(states, indices) {
    const usable = indices.filter((index) => states[index]?.valid && states[index + 1]?.valid);
    const current = columnsFromStates(states, usable);
    const next = usable.map((index) => states[index + 1].vector);
    return {
      dmd: dynamicModeDecomposition(current, next).eigenvalues,
      edmd: extendedDmd(current, next, this.config.ridgeLambda).eigenvalues,
      kernel: kernelKoopman(current, next, this.config.ridgeLambda).eigenvalues
    };
  }
  classifyExpected(expected, atr) {
    return classifyDisplacement(expected, atr, this.config.neutralAtrThreshold);
  }
};

// src/footprint/tick-size.ts
function tickSize(price) {
  if (price >= 1e4) return 10;
  if (price >= 1e3) return 1;
  if (price >= 100) return 0.5;
  if (price >= 10) return 0.1;
  if (price >= 1) return 0.01;
  return 1e-3;
}
function priceToTick(price, tick = tickSize(price)) {
  return Number((Math.round(price / tick) * tick).toFixed(6));
}

// src/hserm/footprint-data.ts
function levelOf(item) {
  if (Array.isArray(item)) return { price: item[0], buy: item[1], sell: item[2] };
  return { price: item.price, buy: item.buy, sell: item.sell };
}
function fromFootprintBar(bar) {
  return {
    time: bar.time,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    totalBuy: bar.totalBuy,
    totalSell: bar.totalSell,
    levels: bar.levels,
    symbol: bar.symbol
  };
}
function normalizeBar(raw) {
  if (raw.incomplete) return null;
  const time = Number(raw.time ?? raw.t);
  const open = Number(raw.open ?? raw.o);
  const high = Number(raw.high ?? raw.h);
  const low = Number(raw.low ?? raw.l);
  const close = Number(raw.close ?? raw.c);
  const totalBuy = Number(raw.totalBuy ?? raw.aggressiveBuy ?? raw.tb ?? 0);
  const totalSell = Number(raw.totalSell ?? raw.aggressiveSell ?? raw.ts ?? 0);
  if (![time, open, high, low, close, totalBuy, totalSell].every((n) => Number.isFinite(n))) return null;
  if (open <= 0 || high < low) return null;
  const source = raw.levels ?? raw.lv ?? [];
  const levels = source.map((item) => levelOf(item)).filter((level) => Number.isFinite(level.price)).map((level) => ({
    price: priceToTick(level.price, tickSize(level.price)),
    buy: Number.isFinite(level.buy) ? Math.max(0, level.buy) : 0,
    sell: Number.isFinite(level.sell) ? Math.max(0, level.sell) : 0
  })).sort((a, b) => a.price - b.price);
  const trades = (raw.trades ?? []).map((trade) => ({
    timestamp: trade.timestamp,
    price: trade.price,
    quoteValue: trade.quoteValue,
    side: String(trade.side).toUpperCase()
  }));
  return {
    time,
    open,
    high,
    low,
    close,
    totalBuy: Math.max(0, totalBuy),
    totalSell: Math.max(0, totalSell),
    levels,
    trades,
    symbol: raw.symbol ?? ""
  };
}
var FootprintData = class _FootprintData {
  bars = [];
  constructor(inputs = []) {
    for (const input of inputs) this.append(input);
  }
  static fromFootprintBars(bars) {
    return new _FootprintData(bars.map(fromFootprintBar));
  }
  append(input) {
    const bar = normalizeBar(input);
    if (!bar) return false;
    this.bars.push(bar);
    return true;
  }
  get length() {
    return this.bars.length;
  }
};

// src/hserm/probability.ts
function emptyProbabilities() {
  return { down: 1 / 3, neutral: 1 / 3, up: 1 / 3 };
}
function normalizeProbabilities(p) {
  const down = Math.max(0, p.down);
  const neutral = Math.max(0, p.neutral);
  const up = Math.max(0, p.up);
  const sum = down + neutral + up;
  if (!(sum > 0)) return emptyProbabilities();
  return { down: down / sum, neutral: neutral / sum, up: up / sum };
}
function argmaxClass(p) {
  if (p.up >= p.down && p.up >= p.neutral) return "UP";
  if (p.down >= p.neutral) return "DOWN";
  return "NEUTRAL";
}
function entropy(p) {
  const values = [p.down, p.neutral, p.up];
  let sum = 0;
  for (const value of values) {
    if (value > 0) sum -= value * Math.log(value);
  }
  return sum / Math.log(3);
}
function probabilitiesFromArray(values) {
  return normalizeProbabilities({
    down: values[0] ?? 0,
    neutral: values[1] ?? 0,
    up: values[2] ?? 0
  });
}
var ProbabilityEstimator = class {
  constructor(minSimilarity = 0.05, minMass = 0.25) {
    this.minSimilarity = minSimilarity;
    this.minMass = minMass;
  }
  prior(labels) {
    const counts = { DOWN: 1, NEUTRAL: 1, UP: 1 };
    for (const label of labels) counts[label] += 1;
    const total = counts.DOWN + counts.NEUTRAL + counts.UP;
    return { down: counts.DOWN / total, neutral: counts.NEUTRAL / total, up: counts.UP / total };
  }
  fromNeighbors(neighbors, prior, index, model) {
    const usable = neighbors.filter((hit) => hit.similarity > 0 && Number.isFinite(hit.similarity));
    const mass = usable.reduce((sum, hit) => sum + hit.similarity, 0);
    const best = usable.reduce((max, hit) => Math.max(max, hit.similarity), 0);
    const ood = !usable.length || best < this.minSimilarity || mass < this.minMass;
    if (ood) {
      return {
        index,
        probabilities: prior,
        predicted: argmaxClass(prior),
        expectedDisplacement: 0,
        uncertainty: 1,
        confidence: 0,
        abstained: true,
        outOfDistribution: true,
        model
      };
    }
    const probabilities = { down: 0, neutral: 0, up: 0 };
    let displacement = 0;
    for (const hit of usable) {
      if (hit.label === "DOWN") probabilities.down += hit.similarity;
      else if (hit.label === "NEUTRAL") probabilities.neutral += hit.similarity;
      else probabilities.up += hit.similarity;
      displacement += hit.similarity * hit.displacement;
    }
    const normalized = normalizeProbabilities(probabilities);
    const expected = displacement / mass;
    const variance = usable.reduce((sum, hit) => sum + hit.similarity * (hit.displacement - expected) ** 2, 0) / mass;
    const uncertainty = Math.min(1, 0.5 * entropy(normalized) + 0.5 * Math.min(1, Math.sqrt(Math.max(0, variance))));
    return {
      index,
      probabilities: normalized,
      predicted: argmaxClass(normalized),
      expectedDisplacement: expected,
      uncertainty,
      confidence: Math.max(0, 1 - uncertainty),
      abstained: false,
      outOfDistribution: false,
      model
    };
  }
  fromScores(values, index, model, expectedDisplacement = 0) {
    const probabilities = probabilitiesFromArray(values);
    const uncertainty = entropy(probabilities);
    return {
      index,
      probabilities,
      predicted: argmaxClass(probabilities),
      expectedDisplacement,
      uncertainty,
      confidence: Math.max(0, 1 - uncertainty),
      abstained: false,
      outOfDistribution: false,
      model
    };
  }
};

// src/hserm/quantum-inspired.ts
function amplitudesFromProbabilities(probabilities) {
  const p = normalizeProbabilities(probabilities);
  return {
    alphaUp: Math.sqrt(p.up),
    betaDown: Math.sqrt(p.down),
    gammaNeutral: Math.sqrt(p.neutral),
    probabilities: {
      up: p.up,
      down: p.down,
      neutral: p.neutral
    }
  };
}
function probabilitiesFromAmplitudes(state) {
  return normalizeProbabilities({
    up: state.alphaUp ** 2,
    down: state.betaDown ** 2,
    neutral: state.gammaNeutral ** 2
  });
}
function complexEmbedding(efforts, responses) {
  const out = [];
  const n = Math.min(efforts.length, responses.length);
  for (let i = 0; i < n; i++) {
    const effort = efforts[i] ?? 0;
    const response = responses[i] ?? 0;
    const magnitude = Math.hypot(effort, response);
    const angle = Math.atan2(response, effort);
    out.push(magnitude * Math.cos(angle), magnitude * Math.sin(angle));
  }
  return out;
}

// src/hserm/hilbert.ts
var HilbertSpaceEmbedding = class {
  constructor(config = DEFAULT_HSERM_CONFIG) {
    this.config = config;
  }
  weightsFor(dim) {
    const weights = Array(dim).fill(1);
    for (let i = 0; i < dim; i++) {
      weights[i] = i % 2 === 0 ? this.config.effortWeight : this.config.responseWeight;
    }
    return weights;
  }
  innerProduct(a, b, weights) {
    const n = Math.min(a.length, b.length);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const w = weights?.[i] ?? (i % 2 === 0 ? this.config.effortWeight : this.config.responseWeight);
      sum += w * (a[i] ?? 0) * (b[i] ?? 0);
    }
    return sum;
  }
  magnitude(a, weights) {
    return Math.sqrt(Math.max(0, this.innerProduct(a, a, weights)));
  }
  distance(a, b, weights) {
    const n = Math.min(a.length, b.length);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const w = weights?.[i] ?? (i % 2 === 0 ? this.config.effortWeight : this.config.responseWeight);
      const d = (a[i] ?? 0) - (b[i] ?? 0);
      sum += w * d * d;
    }
    return Math.sqrt(Math.max(0, sum));
  }
  cosine(a, b, weights) {
    const na = this.magnitude(a, weights);
    const nb = this.magnitude(b, weights);
    if (na < 1e-12 || nb < 1e-12) return 0;
    return this.innerProduct(a, b, weights) / (na * nb);
  }
  project(vector, onto, weights) {
    const denom = this.innerProduct(onto, onto, weights);
    if (denom < 1e-15) return onto.map(() => 0);
    const scale = this.innerProduct(vector, onto, weights) / denom;
    return onto.map((value) => scale * value);
  }
  isOrthogonal(a, b, tol = 1e-8, weights) {
    return Math.abs(this.innerProduct(a, b, weights)) <= tol;
  }
  direction(effort, response) {
    return Math.atan2(response, effort);
  }
  orientationChange(previous, current) {
    return wrapAngle(this.direction(current[0], current[1]) - this.direction(previous[0], previous[1]));
  }
  describe(current, reference, previous) {
    const projection = this.project(current, reference);
    const orientationChange = previous && previous.length >= 2 && current.length >= 2 ? this.orientationChange([previous[0], previous[1]], [current[0], current[1]]) : 0;
    const cosine = this.cosine(current, reference);
    return {
      magnitude: this.magnitude(current),
      direction: current.length >= 2 ? this.direction(current[0], current[1]) : 0,
      innerProduct: this.innerProduct(current, reference),
      cosine,
      distance: this.distance(current, reference),
      orthogonal: this.isOrthogonal(current, reference, 1e-6),
      projection,
      orientationChange
    };
  }
  /** Unit coordinates are not required; this is the Euclidean check used by tests. */
  euclideanInner(a, b) {
    return dot(a, b);
  }
  euclideanNorm(a) {
    return norm(a);
  }
};

// src/hserm/sequential-state.ts
var SequentialStateEncoder = class {
  constructor(config = DEFAULT_HSERM_CONFIG) {
    this.config = config;
    this.hilbert = new HilbertSpaceEmbedding(config);
  }
  hilbert;
  encode(series, lookback = this.config.lookback) {
    return series.map((_, index) => this.encodeAt(series, index, lookback));
  }
  encodeAt(series, index, lookback = this.config.lookback) {
    const start = index - lookback + 1;
    const vector = [];
    const magnitude = [];
    const efforts = [];
    const responses = [];
    let valid = start >= 0;
    for (let i = Math.max(0, start); i <= index; i++) {
      const point = series[i];
      if (!point?.valid) valid = false;
    }
    if (start < 0 || !valid) {
      return { index, lookback, vector: [], magnitude: [], efforts: [], responses: [], valid: false };
    }
    for (let i = start; i <= index; i++) {
      const point = series[i];
      vector.push(point.effort, point.response);
      magnitude.push(Math.log1p(point.absDelta), Math.log1p(point.volume), Number.isFinite(point.structuralResponseAtr) ? point.structuralResponseAtr : 0);
      efforts.push(point.effort);
      responses.push(point.response);
    }
    return { index, lookback, vector, magnitude, efforts, responses, valid: vector.length === lookback * 2 };
  }
  /** Retrieval vector: ordered effort–response, optional magnitude, current geometry. */
  retrievalVector(state, point, unexpected, previousEffectiveness) {
    const out = state.vector.slice();
    if (this.config.includeMagnitude) out.push(...state.magnitude);
    out.push(
      Number.isFinite(unexpected) ? unexpected : 0,
      Number.isFinite(point.effectiveness) ? point.effectiveness : 0,
      Number.isFinite(previousEffectiveness) ? point.effectiveness - previousEffectiveness : 0,
      Number.isFinite(point.structuralResponseAtr) ? point.structuralResponseAtr : 0,
      Number.isFinite(point.magnitude) ? point.magnitude : 0,
      Number.isFinite(point.angle) ? point.angle : 0
    );
    return out;
  }
};
function candleVelocity(series, index) {
  const current = series[index];
  const previous = series[index - 1];
  if (!current?.valid || !previous?.valid) return [0, 0];
  return [current.effort - previous.effort, current.response - previous.response];
}
function angleBetween(a, b) {
  const na = Math.hypot(a[0], a[1]);
  const nb = Math.hypot(b[0], b[1]);
  if (na < 1e-12 || nb < 1e-12) return 0;
  const cos = Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1]) / (na * nb)));
  return Math.acos(cos);
}
function trajectoryAt(series, states, index, hilbert = new HilbertSpaceEmbedding()) {
  const current = states[index];
  const previous = states[index - 1];
  const older = states[index - 2];
  if (!current?.valid || !previous?.valid) return null;
  const windowVelocity = current.vector.map((value, i) => value - (previous.vector[i] ?? 0));
  const prevVelocity = older?.valid ? previous.vector.map((value, i) => value - (older.vector[i] ?? 0)) : windowVelocity.map(() => 0);
  const windowAcceleration = windowVelocity.map((value, i) => value - (prevVelocity[i] ?? 0));
  const shared = current.lookback - 1;
  let overlap = 0;
  for (let k = 0; k < shared; k++) {
    const prevE = previous.vector[(k + 1) * 2] ?? 0;
    const prevR = previous.vector[(k + 1) * 2 + 1] ?? 0;
    const curE = current.vector[k * 2] ?? 0;
    const curR = current.vector[k * 2 + 1] ?? 0;
    overlap += (prevE - curE) ** 2 + (prevR - curR) ** 2;
  }
  const contentVelocity = candleVelocity(series, index);
  const prevContent = candleVelocity(series, index - 1);
  const curvature = angleBetween(prevContent, contentVelocity);
  const centroid = current.vector.map(() => 0);
  let count = 0;
  for (let i = Math.max(0, index - current.lookback); i < index; i++) {
    const state = states[i];
    if (!state?.valid) continue;
    for (let j = 0; j < centroid.length; j++) centroid[j] += state.vector[j] ?? 0;
    count += 1;
  }
  if (count) for (let j = 0; j < centroid.length; j++) centroid[j] /= count;
  const centroidDistance = count ? hilbert.distance(current.vector, centroid) : 0;
  const prevCentroidDistance = previous.valid && count ? hilbert.distance(previous.vector, centroid) : centroidDistance;
  const point = series[index];
  const prevPoint = series[index - 1];
  return {
    index,
    windowVelocity,
    windowAcceleration,
    windowDisplacement: norm(windowVelocity),
    contentVelocity,
    contentDisplacement: Math.hypot(contentVelocity[0], contentVelocity[1]),
    overlapResidual: Math.sqrt(overlap),
    orientationChange: wrapAngle((point.angle || 0) - (prevPoint.angle || 0)),
    curvature,
    persistence: hilbert.cosine(current.vector, previous.vector),
    candlePersistence: hilbert.cosine([point.effort, point.response], [prevPoint.effort, prevPoint.response]),
    centroidDistance,
    convergence: prevCentroidDistance - centroidDistance,
    regimeChanged: point.hypothesis !== prevPoint.hypothesis
  };
}

// src/hserm/spatiotemporal.ts
function levelMap(bar) {
  const map = /* @__PURE__ */ new Map();
  for (const level of bar.levels) {
    const price = priceToTick(level.price, tickSize(level.price));
    const prev = map.get(price) ?? { buy: 0, sell: 0 };
    prev.buy += level.buy;
    prev.sell += level.sell;
    map.set(price, prev);
  }
  return map;
}
function eventResponse(bar, price) {
  if (!bar.trades.length) return null;
  const hits = [];
  for (let i = 0; i < bar.trades.length; i++) {
    const trade = bar.trades[i];
    if (priceToTick(trade.price) !== price) continue;
    const later = bar.trades[Math.min(bar.trades.length - 1, i + 3)];
    if (!later) continue;
    hits.push(later.price - trade.price);
  }
  if (!hits.length) return null;
  return hits.reduce((s, v) => s + v, 0) / hits.length;
}
function encodeSpatiotemporal(bars, series, index, config = DEFAULT_HSERM_CONFIG) {
  const bar = bars[index];
  const point = series[index];
  const atr = Number.isFinite(point.atrPrior) ? point.atrPrior : 1;
  const tick = tickSize(bar.close);
  const closeTick = priceToTick(bar.close, tick);
  const levels = levelMap(bar);
  const vector = [];
  let usedEvent = bar.trades.length > 0;
  let volumeSum = 0;
  let weighted = 0;
  let maxVolume = 0;
  for (let offset = -config.spatialHalfWidth; offset <= config.spatialHalfWidth; offset++) {
    const price = Number((closeTick + offset * tick).toFixed(6));
    const level = levels.get(price) ?? { buy: 0, sell: 0 };
    const volume = level.buy + level.sell;
    const effort = (level.buy - level.sell) / (volume + config.epsilon);
    const event = eventResponse(bar, price);
    const traded = price >= bar.low && price <= bar.high ? 1 : 0;
    const proxy = (bar.close - price) / (atr + config.epsilon) * traded;
    const response = event == null ? proxy : event / (atr + config.epsilon);
    if (event == null) usedEvent = false;
    vector.push(effort, response, Math.log1p(volume));
    volumeSum += volume;
    weighted += volume * offset;
    maxVolume = Math.max(maxVolume, volume);
  }
  const centroid = volumeSum > 0 ? weighted / volumeSum : 0;
  const concentration = volumeSum > 0 ? maxVolume / volumeSum : 0;
  let previousCentroid = centroid;
  if (index > 0) {
    const prev = bars[index - 1];
    const prevTick = tickSize(prev.close);
    const prevClose2 = priceToTick(prev.close, prevTick);
    let prevVol = 0;
    let prevWeighted = 0;
    for (const level of prev.levels) {
      const volume = level.buy + level.sell;
      prevVol += volume;
      prevWeighted += volume * ((level.price - prevClose2) / prevTick);
    }
    previousCentroid = prevVol > 0 ? prevWeighted / prevVol : 0;
  }
  let historicalAtClose = 0;
  const from = Math.max(0, index - config.lookback);
  for (let i = from; i < index; i++) {
    for (const level of bars[i].levels) {
      if (Math.abs(level.price - closeTick) <= tick / 2) historicalAtClose += level.buy + level.sell;
    }
  }
  const prevClose = bars[index - 1]?.close ?? bar.open;
  const gained = Math.abs(bar.close - prevClose) / Math.max(tick, config.epsilon);
  const retained = bars[index - 1] && Math.sign(bar.close - prevClose) === Math.sign(prevClose - (bars[index - 2]?.close ?? prevClose)) ? 1 : 0;
  vector.push(centroid, concentration, centroid - previousCentroid, Math.log1p(historicalAtClose), gained, retained);
  return {
    index,
    vector,
    responseKind: usedEvent ? "event" : "candle-close-proxy",
    centroid,
    concentration,
    migration: centroid - previousCentroid,
    historicalAtClose,
    gained,
    retained
  };
}

// src/hserm/retrieval.ts
var TrajectoryRetriever = class {
  constructor(config = DEFAULT_HSERM_CONFIG) {
    this.config = config;
    this.hilbert = new HilbertSpaceEmbedding(config);
    this.estimator = new ProbabilityEstimator(config.minSimilarity, config.minSimilarityMass);
    this.kernel = new KernelSimilarity(config);
  }
  hilbert;
  estimator;
  library = [];
  kernel;
  setLibrary(items) {
    this.library = items.slice();
    if (this.config.rbfGamma == null && items.length) {
      this.kernel = new KernelSimilarity(this.config, {}, medianGamma(items.map((item) => item.vector)));
    }
  }
  eligible(queryIndex) {
    const oldest = Math.max(0, queryIndex - this.config.maxHistory);
    return this.library.filter(
      (item) => item.outcomeIndex <= queryIndex && item.index <= queryIndex - 1 && item.index >= oldest
    );
  }
  distance(a, b) {
    return this.hilbert.distance(a, b, Array.from({ length: a.length }, () => 1));
  }
  neighbors(query, queryIndex, mode = this.config.retrievalMode, queryTrajectory) {
    const pool = this.eligible(queryIndex);
    if (!pool.length) return [];
    if (mode === "knn") {
      const ranked = pool.map((item) => ({ item, distance: this.distance(query, item.vector) })).sort((a, b) => a.distance - b.distance).slice(0, this.config.neighbors);
      return ranked.map(({ item, distance }) => {
        const cosine = Math.max(0, this.hilbert.cosine(query, item.vector, Array.from({ length: query.length }, () => 1)));
        return {
          index: item.index,
          similarity: cosine / (1 + distance),
          distance,
          label: item.label,
          displacement: item.displacement
        };
      });
    }
    if (mode === "trajectory") {
      return pool.map((item) => {
        const left = queryTrajectory ?? query;
        const right = item.trajectory ?? item.vector;
        const distance = norm(left.map((value, i) => value - (right[i] ?? 0)));
        const similarity = Math.exp(-distance * distance / (2 * Math.max(1e-6, left.length)));
        return {
          index: item.index,
          similarity,
          distance,
          label: item.label,
          displacement: item.displacement
        };
      });
    }
    return pool.map((item) => {
      const similarity = this.kernel.weight(query, item.vector);
      return {
        index: item.index,
        similarity,
        distance: this.distance(query, item.vector),
        label: item.label,
        displacement: item.displacement
      };
    });
  }
  predict(query, queryIndex, model, mode = this.config.retrievalMode, queryTrajectory) {
    const pool = this.eligible(queryIndex);
    const prior = this.estimator.prior(pool.map((item) => item.label));
    const hits = this.neighbors(query, queryIndex, mode, queryTrajectory);
    if (mode === "kernel" || mode === "trajectory") {
      hits.sort((a, b) => b.similarity - a.similarity);
    }
    const chosen = mode === "knn" ? hits : hits.slice(0, Math.max(this.config.neighbors * 4, this.config.neighbors));
    return this.estimator.fromNeighbors(chosen, prior, queryIndex, model);
  }
  kernelMatrix(limit = 24) {
    const sample = this.library.slice(-limit);
    return this.kernel.gram(sample.map((item) => item.vector));
  }
};

// src/hserm/models.ts
function prepareSeries(input, config) {
  const data = input instanceof FootprintData ? input : new FootprintData(input);
  const encoder = new EffortResponseEncoder(config);
  const points = encoder.encode(data);
  const states = new SequentialStateEncoder(config).encode(points, config.lookback);
  const labels = data.bars.map((_, index) => labelAt(data.bars, points, index, config));
  return { bars: data.bars, points, states, labels };
}
function finiteRow(row) {
  return row.map((value) => Number.isFinite(value) ? value : 0);
}
function priceFeatures(series, index, lookback) {
  const out = [];
  for (let k = lookback - 1; k >= 0; k--) {
    const point = series.points[index - k];
    out.push(point && Number.isFinite(point.structuralResponseAtr) ? point.structuralResponseAtr : 0);
  }
  return out;
}
function deltaFeatures(series, index, lookback) {
  const out = [];
  for (let k = lookback - 1; k >= 0; k--) {
    const point = series.points[index - k];
    out.push(point?.effort ?? 0, Math.log1p(point?.absDelta ?? 0));
  }
  return out;
}
function currentFeatures(series, index) {
  const point = series.points[index];
  return [point.effort, point.response, Math.log1p(point.absDelta), Math.log1p(point.volume)];
}
function sequentialFeatures(series, index, unexpected) {
  const state = series.states[index];
  const point = series.points[index];
  return finiteRow([
    ...state.vector,
    ...state.magnitude,
    unexpected,
    point.effectiveness,
    point.structuralResponseAtr,
    point.magnitude,
    point.angle
  ]);
}
function fitSoftmax(rows, labels, steps, rate, lambda = 0.01) {
  const means = columnMeans(rows);
  const stds = columnStd(rows, means);
  const scaled = rows.map((row) => [1, ...standardizeRow(row, means, stds)]);
  const p = scaled[0]?.length ?? 1;
  const weights = Array.from({ length: 3 }, () => Array(p).fill(0));
  if (!scaled.length) return { weights, means, stds };
  for (let step = 0; step < steps; step++) {
    const grad = weights.map((row) => row.map(() => 0));
    for (let i = 0; i < scaled.length; i++) {
      const x = scaled[i];
      const logits = weights.map((w) => w.reduce((sum, value, j) => sum + value * (x[j] ?? 0), 0));
      const probs = softmax(logits);
      for (let c = 0; c < 3; c++) {
        const error = (probs[c] ?? 0) - (labels[i] === c ? 1 : 0);
        for (let j = 0; j < p; j++) grad[c][j] += error * (x[j] ?? 0);
      }
    }
    const lr = rate / (1 + step / 40);
    for (let c = 0; c < 3; c++) {
      for (let j = 0; j < p; j++) {
        const penalty = j === 0 ? 0 : lambda * weights[c][j];
        weights[c][j] -= lr * (grad[c][j] / scaled.length + penalty);
      }
    }
  }
  return { weights, means, stds };
}
function predictSoftmax(model, row) {
  const x = [1, ...standardizeRow(row, model.means, model.stds)];
  const logits = model.weights.map((w) => w.reduce((sum, value, j) => sum + value * (x[j] ?? 0), 0));
  return softmax(logits);
}
function trainIndices(series, endExclusive) {
  const out = [];
  for (let i = 0; i < endExclusive; i++) {
    if (!series.states[i]?.valid) continue;
    if (!series.labels[i]) continue;
    if (i + 1 > endExclusive) continue;
    out.push(i);
  }
  return out;
}
function fitModels(series, trainEnd, config = DEFAULT_HSERM_CONFIG) {
  const indices = trainIndices(series, trainEnd);
  const expected = fitExpectedResponse(series.points, indices, config);
  const labels = indices.map((index) => classIndex(series.labels[index].label));
  const counts = [1, 1, 1];
  for (const label of labels) counts[label] += 1;
  const total = counts.reduce((s, v) => s + v, 0);
  const prior = counts.map((value) => value / total);
  const collect = (builder) => indices.map((index) => finiteRow(builder(index)));
  const softmax2 = {
    M1: fitSoftmax(collect((index) => priceFeatures(series, index, config.lookback)), labels, config.logisticSteps, config.logisticRate),
    M2: fitSoftmax(collect((index) => deltaFeatures(series, index, config.lookback)), labels, config.logisticSteps, config.logisticRate),
    M3: fitSoftmax(collect((index) => currentFeatures(series, index)), labels, config.logisticSteps, config.logisticRate),
    M4: fitSoftmax(
      collect((index) => sequentialFeatures(series, index, unexpectedResponseAt(series.points, index, expected, config))),
      labels,
      config.logisticSteps,
      config.logisticRate
    )
  };
  const evolution = new EvolutionOperator(config);
  evolution.fitTransitions(
    series.states,
    indices,
    indices.map((index) => series.labels[index].displacement)
  );
  const retrievalRows = indices.map(
    (index) => sequentialFeatures(series, index, unexpectedResponseAt(series.points, index, expected, config))
  );
  return {
    config,
    trainEnd,
    expected,
    prior,
    softmax: softmax2,
    evolution,
    gamma: config.rbfGamma ?? medianGamma(retrievalRows)
  };
}
function libraryFor(series, fitted, queryIndex, builder, trajectory = false) {
  const items = [];
  const start = Math.max(0, queryIndex - fitted.config.maxHistory);
  for (let index = start; index <= queryIndex - 1; index++) {
    if (!series.states[index]?.valid || !series.labels[index]) continue;
    if (index + 1 > queryIndex) continue;
    const item = {
      index,
      vector: finiteRow(builder(index)),
      label: series.labels[index].label,
      displacement: series.labels[index].displacement,
      outcomeIndex: index + 1
    };
    if (trajectory) {
      const feat = trajectoryAt(series.points, series.states, index);
      item.trajectory = feat ? [feat.contentVelocity[0], feat.contentVelocity[1], feat.contentDisplacement, feat.curvature] : item.vector;
    }
    items.push(item);
  }
  return items;
}
function retrievalPrediction(series, fitted, index, model, builder, mode, kernel = fitted.config.kernel) {
  const config = mergeHsermConfig({ ...fitted.config, kernel, rbfGamma: fitted.gamma });
  const retriever = new TrajectoryRetriever(config);
  retriever.setLibrary(libraryFor(series, fitted, index, builder, mode === "trajectory"));
  const query = finiteRow(builder(index));
  const feat = trajectoryAt(series.points, series.states, index);
  const trajectory = feat ? [feat.contentVelocity[0], feat.contentVelocity[1], feat.contentDisplacement, feat.curvature] : query;
  return retriever.predict(query, index, model, mode, trajectory);
}
function predictModel(series, fitted, index, model) {
  const config = fitted.config;
  const estimator = new ProbabilityEstimator(config.minSimilarity, config.minSimilarityMass);
  const unexpected = unexpectedResponseAt(series.points, index, fitted.expected, config);
  if (model === "M0") {
    return estimator.fromScores(fitted.prior, index, "M0");
  }
  if (model === "M1" || model === "M2" || model === "M3" || model === "M4") {
    const row = model === "M1" ? priceFeatures(series, index, config.lookback) : model === "M2" ? deltaFeatures(series, index, config.lookback) : model === "M3" ? currentFeatures(series, index) : sequentialFeatures(series, index, unexpected);
    const scores = predictSoftmax(fitted.softmax[model], finiteRow(row));
    return estimator.fromScores(scores, index, model);
  }
  if (model === "M5") {
    return retrievalPrediction(
      series,
      fitted,
      index,
      "M5",
      (sample) => sequentialFeatures(series, sample, unexpectedResponseAt(series.points, sample, fitted.expected, config)),
      "knn"
    );
  }
  if (model === "M6") {
    return retrievalPrediction(
      series,
      fitted,
      index,
      "M6",
      (sample) => sequentialFeatures(series, sample, unexpectedResponseAt(series.points, sample, fitted.expected, config)),
      "kernel",
      config.kernel
    );
  }
  if (model === "M7") {
    const state = series.states[index];
    const atr = series.points[index].atrKnown;
    const forecast = fitted.evolution.probabilities(state.vector, Number.isFinite(atr) ? atr : 1);
    const prediction = estimator.fromScores(
      [forecast.probabilities.down, forecast.probabilities.neutral, forecast.probabilities.up],
      index,
      "M7",
      forecast.expected
    );
    prediction.expectedDisplacement = forecast.expected;
    return prediction;
  }
  if (model === "M8") {
    return retrievalPrediction(
      series,
      fitted,
      index,
      "M8",
      (sample) => encodeSpatiotemporal(series.bars, series.points, sample, config).vector,
      "kernel",
      "rbf"
    );
  }
  const classical = retrievalPrediction(
    series,
    fitted,
    index,
    "M9",
    (sample) => {
      const state = series.states[sample];
      return complexEmbedding(state.efforts, state.responses);
    },
    "kernel",
    "rbf"
  );
  const amplitudes = amplitudesFromProbabilities(classical.probabilities);
  const restored = probabilitiesFromAmplitudes(amplitudes);
  return { ...classical, probabilities: restored, model: "M9" };
}

// src/hserm/predict-candles.ts
function rowFrom(prediction, series, index) {
  const label = series.labels[index];
  const next = series.bars[index + 1];
  return {
    index,
    time: series.bars[index].time,
    nextIndex: index + 1,
    nextTime: next?.time ?? null,
    model: prediction.model,
    predicted: prediction.predicted,
    pDown: prediction.probabilities.down,
    pNeutral: prediction.probabilities.neutral,
    pUp: prediction.probabilities.up,
    expectedDisplacement: prediction.expectedDisplacement,
    uncertainty: prediction.uncertainty,
    confidence: prediction.confidence,
    abstained: prediction.abstained,
    actual: label?.label ?? null,
    actualDisplacement: label?.displacement ?? null,
    correct: label ? prediction.predicted === label.label : null
  };
}
function predictEachCandle(input, options = {}) {
  const config = mergeHsermConfig({
    ...DEFAULT_HSERM_CONFIG,
    evalStride: 1,
    ...options.config
  });
  const model = options.model ?? "M6";
  const series = prepareSeries(input, config);
  const out = [];
  if (series.bars.length <= config.minTrain) return out;
  let fitted = fitModels(series, config.minTrain, config);
  let lastFit = config.minTrain;
  for (let index = config.minTrain; index < series.bars.length; index++) {
    if (!series.states[index]?.valid) continue;
    if (index - lastFit >= config.walkStep) {
      fitted = fitModels(series, index, config);
      lastFit = index;
    }
    out.push(rowFrom(predictModel(series, fitted, index, model), series, index));
  }
  return out;
}

// src/hserm/browser.ts
function levelsOf(bar) {
  const source = bar.levels;
  if (!source) return [];
  if (source instanceof Map) return [...source.values()];
  if (Array.isArray(source)) {
    return source.map((item) => Array.isArray(item) ? { price: item[0], buy: item[1], sell: item[2] } : item);
  }
  return [];
}
function toInput(bar) {
  return {
    time: bar.time,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    totalBuy: bar.totalBuy ?? 0,
    totalSell: bar.totalSell ?? 0,
    levels: levelsOf(bar)
  };
}
function chartCandlePredictions(bars, liveTime = null) {
  const completed = bars.filter((bar) => liveTime == null || bar.time !== liveTime).slice(-360);
  const rows = predictEachCandle(completed.map(toInput), {
    model: "M6",
    config: {
      lookback: 5,
      minTrain: 48,
      walkStep: 40,
      logisticSteps: 40,
      neighbors: 15,
      maxHistory: 240
    }
  });
  const byTime = {};
  for (const row of rows) {
    const target = completed[row.nextIndex];
    if (target) byTime[String(target.time)] = row;
    else if (liveTime != null && row.nextIndex === completed.length) byTime[String(liveTime)] = row;
  }
  const nextCall = rows.length ? rows[rows.length - 1] : null;
  const nextFromTime = nextCall ? completed[nextCall.index]?.time ?? null : null;
  return { byTime, nextCall, nextFromTime };
}
export {
  chartCandlePredictions
};
