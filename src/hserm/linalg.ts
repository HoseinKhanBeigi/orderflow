/** Small dense linear algebra used by HSERM. No external numeric dependency. */

export function zeros(n: number, m = n): number[][] {
  return Array.from({ length: n }, () => Array<number>(m).fill(0));
}

export function identity(n: number): number[][] {
  const out = zeros(n);
  for (let i = 0; i < n; i++) out[i]![i] = 1;
  return out;
}

export function cloneMatrix(a: number[][]): number[][] {
  return a.map((row) => row.slice());
}

export function transpose(a: number[][]): number[][] {
  const rows = a.length;
  const cols = a[0]?.length ?? 0;
  const out = zeros(cols, rows);
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) out[j]![i] = a[i]![j]!;
  }
  return out;
}

export function matmul(a: number[][], b: number[][]): number[][] {
  const n = a.length;
  const k = a[0]?.length ?? 0;
  const m = b[0]?.length ?? 0;
  const out = zeros(n, m);
  for (let i = 0; i < n; i++) {
    for (let p = 0; p < k; p++) {
      const aip = a[i]![p]!;
      if (aip === 0) continue;
      for (let j = 0; j < m; j++) out[i]![j]! += aip * b[p]![j]!;
    }
  }
  return out;
}

export function matvec(a: number[][], x: number[]): number[] {
  return a.map((row) => row.reduce((sum, value, j) => sum + value * (x[j] ?? 0), 0));
}

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += (a[i] ?? 0) * (b[i] ?? 0);
  return sum;
}

export function norm(a: ArrayLike<number>): number {
  return Math.sqrt(Math.max(0, dot(a, a)));
}

export function addScaled(target: number[], source: ArrayLike<number>, scale: number): void {
  for (let i = 0; i < target.length; i++) target[i]! += scale * (source[i] ?? 0);
}

export function mean(values: number[]): number {
  if (!values.length) return 0;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function wrapAngle(delta: number): number {
  let value = delta;
  while (value > Math.PI) value -= 2 * Math.PI;
  while (value < -Math.PI) value += 2 * Math.PI;
  return value;
}

export function quantile(values: number[], q: number): number {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const pos = Math.min(sorted.length - 1, Math.max(0, q * (sorted.length - 1)));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  const w = pos - lo;
  return sorted[lo]! * (1 - w) + sorted[hi]! * w;
}

/** Solve A X = B. A is n×n, B is n×m. Returns X as n×m. */
export function solveMany(aInput: number[][], bInput: number[][]): number[][] {
  const n = aInput.length;
  const m = bInput[0]?.length ?? 0;
  const a = cloneMatrix(aInput);
  const b = cloneMatrix(bInput);

  for (let col = 0; col < n; col++) {
    let pivot = col;
    let best = Math.abs(a[col]![col]!);
    for (let row = col + 1; row < n; row++) {
      const value = Math.abs(a[row]![col]!);
      if (value > best) {
        best = value;
        pivot = row;
      }
    }
    if (best < 1e-14) a[col]![col]! += 1e-10;
    if (pivot !== col) {
      const tmpA = a[col]!;
      a[col] = a[pivot]!;
      a[pivot] = tmpA;
      const tmpB = b[col]!;
      b[col] = b[pivot]!;
      b[pivot] = tmpB;
    }
    const diag = a[col]![col]!;
    for (let row = col + 1; row < n; row++) {
      const factor = a[row]![col]! / diag;
      a[row]![col] = 0;
      for (let j = col + 1; j < n; j++) a[row]![j]! -= factor * a[col]![j]!;
      for (let j = 0; j < m; j++) b[row]![j]! -= factor * b[col]![j]!;
    }
  }

  const x = zeros(n, m);
  for (let col = n - 1; col >= 0; col--) {
    const diag = a[col]![col]!;
    for (let j = 0; j < m; j++) {
      let sum = b[col]![j]!;
      for (let k = col + 1; k < n; k++) sum -= a[col]![k]! * x[k]![j]!;
      x[col]![j] = Math.abs(diag) < 1e-14 ? 0 : sum / diag;
    }
  }
  return x;
}

export function solve(a: number[][], b: number[]): number[] {
  const rhs = b.map((value) => [value]);
  return solveMany(a, rhs).map((row) => row[0]!);
}

export function invert(a: number[][]): number[][] {
  return solveMany(a, identity(a.length));
}

/** Ridge coefficients for X β ≈ y. Intercept column, if present, is not penalized. */
export function ridgeFit(x: number[][], y: number[], lambda: number, penalizeIntercept = true): number[] {
  const n = x.length;
  const p = x[0]?.length ?? 0;
  if (!n || !p) return Array<number>(p).fill(0);
  const xtx = zeros(p);
  const xty = Array<number>(p).fill(0);
  for (let i = 0; i < n; i++) {
    const row = x[i]!;
    for (let a = 0; a < p; a++) {
      xty[a]! += row[a]! * (y[i] ?? 0);
      for (let b = 0; b < p; b++) xtx[a]![b]! += row[a]! * row[b]!;
    }
  }
  for (let a = 0; a < p; a++) {
    if (!penalizeIntercept && a === 0) continue;
    xtx[a]![a]! += lambda;
  }
  return solve(xtx, xty);
}

export function ridgePredict(beta: number[], x: number[]): number {
  return dot(beta, x);
}

/**
 * Regularized linear map U such that Y ≈ U X.
 * Columns of X and Y are states. Returns U as outDim × inDim.
 */
export function ridgeOperator(columnsX: number[][], columnsY: number[][], lambda: number): number[][] {
  const dim = columnsX[0]?.length ?? 0;
  const samples = columnsX.length;
  if (!dim || !samples) return zeros(dim);
  const gram = zeros(dim);
  const cross = zeros(dim);
  for (let s = 0; s < samples; s++) {
    const x = columnsX[s]!;
    const y = columnsY[s]!;
    for (let i = 0; i < dim; i++) {
      for (let j = 0; j < dim; j++) {
        gram[i]![j]! += x[i]! * x[j]!;
        cross[i]![j]! += y[i]! * x[j]!;
      }
    }
  }
  for (let i = 0; i < dim; i++) gram[i]![i]! += lambda;
  // U = cross * gram^{-1}  =>  gram^T U^T = cross^T
  const solved = solveMany(transpose(gram), transpose(cross));
  return transpose(solved);
}

export interface ComplexEigen {
  re: number;
  im: number;
}

/** Jacobi eigenvalue decomposition of a real symmetric matrix. Vectors are columns. */
export function symmetricEigen(input: number[][]): { values: number[]; vectors: number[][] } {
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
        const value = Math.abs(a[i]![j]!);
        if (value > max) {
          max = value;
          p = i;
          q = j;
        }
      }
    }
    if (max < 1e-12 || n < 2) break;
    const app = a[p]![p]!;
    const aqq = a[q]![q]!;
    const apq = a[p]![q]!;
    const tau = (aqq - app) / (2 * apq);
    const t = Math.sign(tau || 1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;
    for (let k = 0; k < n; k++) {
      if (k === p || k === q) continue;
      const akp = a[k]![p]!;
      const akq = a[k]![q]!;
      a[k]![p] = a[p]![k] = c * akp - s * akq;
      a[k]![q] = a[q]![k] = s * akp + c * akq;
    }
    a[p]![p] = app - t * apq;
    a[q]![q] = aqq + t * apq;
    a[p]![q] = a[q]![p] = 0;
    for (let k = 0; k < n; k++) {
      const vkp = v[k]![p]!;
      const vkq = v[k]![q]!;
      v[k]![p] = c * vkp - s * vkq;
      v[k]![q] = s * vkp + c * vkq;
    }
  }
  const values = Array.from({ length: n }, (_, i) => a[i]![i]!);
  const order = values.map((value, index) => ({ value, index })).sort((a0, b0) => b0.value - a0.value);
  return {
    values: order.map((item) => item.value),
    vectors: Array.from({ length: n }, (_, row) => order.map((item) => v[row]![item.index]!)),
  };
}

function hessenberg(input: number[][]): number[][] {
  const n = input.length;
  const h = cloneMatrix(input);
  for (let k = 0; k < n - 2; k++) {
    let normSq = 0;
    for (let i = k + 1; i < n; i++) normSq += h[i]![k]! * h[i]![k]!;
    const normX = Math.sqrt(normSq);
    if (normX < 1e-14) continue;
    const sign = h[k + 1]![k]! >= 0 ? 1 : -1;
    const u = Array<number>(n).fill(0);
    u[k + 1] = h[k + 1]![k]! + sign * normX;
    for (let i = k + 2; i < n; i++) u[i] = h[i]![k]!;
    let uNorm = 0;
    for (let i = k + 1; i < n; i++) uNorm += u[i]! * u[i]!;
    if (uNorm < 1e-18) continue;
    for (let j = k; j < n; j++) {
      let dotU = 0;
      for (let i = k + 1; i < n; i++) dotU += u[i]! * h[i]![j]!;
      const scale = (2 * dotU) / uNorm;
      for (let i = k + 1; i < n; i++) h[i]![j]! -= scale * u[i]!;
    }
    for (let i = 0; i < n; i++) {
      let dotU = 0;
      for (let j = k + 1; j < n; j++) dotU += h[i]![j]! * u[j]!;
      const scale = (2 * dotU) / uNorm;
      for (let j = k + 1; j < n; j++) h[i]![j]! -= scale * u[j]!;
    }
  }
  return h;
}

function qrStep(h: number[][], n: number, shift: number): void {
  const cs = Array<number>(n).fill(0);
  const sn = Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) h[i]![i]! -= shift;
  for (let k = 0; k < n - 1; k++) {
    const a = h[k]![k]!;
    const b = h[k + 1]![k]!;
    const r = Math.hypot(a, b) || 1e-18;
    cs[k] = a / r;
    sn[k] = b / r;
    for (let j = k; j < n; j++) {
      const hjk = h[k]![j]!;
      const hj1 = h[k + 1]![j]!;
      h[k]![j] = cs[k]! * hjk + sn[k]! * hj1;
      h[k + 1]![j] = -sn[k]! * hjk + cs[k]! * hj1;
    }
  }
  for (let k = 0; k < n - 1; k++) {
    for (let i = 0; i <= Math.min(n - 1, k + 2); i++) {
      const hik = h[i]![k]!;
      const hik1 = h[i]![k + 1]!;
      h[i]![k] = cs[k]! * hik + sn[k]! * hik1;
      h[i]![k + 1] = -sn[k]! * hik + cs[k]! * hik1;
    }
  }
  for (let i = 0; i < n; i++) h[i]![i]! += shift;
  for (let i = 2; i < n; i++) {
    for (let j = 0; j < i - 1; j++) h[i]![j] = 0;
  }
}

/** Eigenvalues of a real square matrix, including complex conjugate pairs. */
export function eigenvalues(input: number[][]): ComplexEigen[] {
  const n = input.length;
  if (n === 0) return [];
  if (n === 1) return [{ re: input[0]![0]!, im: 0 }];
  const h = hessenberg(input);
  const out: ComplexEigen[] = [];
  let m = n;
  let guard = 0;
  const limit = 80 * n + 40;
  while (m > 0 && guard < limit) {
    guard += 1;
    if (m === 1) {
      out.push({ re: h[0]![0]!, im: 0 });
      break;
    }
    const sub = Math.abs(h[m - 1]![m - 2]!);
    const scale = Math.abs(h[m - 1]![m - 1]!) + Math.abs(h[m - 2]![m - 2]!) + 1e-15;
    if (sub <= 1e-10 * scale) {
      out.push({ re: h[m - 1]![m - 1]!, im: 0 });
      m -= 1;
      continue;
    }
    if (m === 2 || (m > 2 && Math.abs(h[m - 2]![m - 3]!) <= 1e-10 * scale && guard > 8)) {
      const a = h[m - 2]![m - 2]!;
      const b = h[m - 2]![m - 1]!;
      const c = h[m - 1]![m - 2]!;
      const d = h[m - 1]![m - 1]!;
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
        // Continue; remaining block handled on later iterations.
      }
      continue;
    }
    const p = m - 1;
    const q = m - 2;
    const shift = h[p]![p]!;
    qrStep(h, m, shift);
    void q;
  }
  while (out.length < n && m > 0) {
    out.push({ re: h[m - 1]![m - 1]!, im: 0 });
    m -= 1;
  }
  return out;
}

export function frobenius(a: number[][]): number {
  let sum = 0;
  for (const row of a) for (const value of row) sum += value * value;
  return Math.sqrt(sum);
}

export function columnMeans(rows: number[][]): number[] {
  const p = rows[0]?.length ?? 0;
  const out = Array<number>(p).fill(0);
  if (!rows.length) return out;
  for (const row of rows) for (let j = 0; j < p; j++) out[j]! += row[j] ?? 0;
  for (let j = 0; j < p; j++) out[j]! /= rows.length;
  return out;
}

export function columnStd(rows: number[][], means: number[]): number[] {
  const p = means.length;
  const out = Array<number>(p).fill(0);
  if (rows.length < 2) return out.map(() => 1);
  for (const row of rows) {
    for (let j = 0; j < p; j++) {
      const d = (row[j] ?? 0) - means[j]!;
      out[j]! += d * d;
    }
  }
  for (let j = 0; j < p; j++) out[j] = Math.sqrt(out[j]! / (rows.length - 1)) || 1;
  return out;
}

export function standardizeRow(row: number[], means: number[], stds: number[]): number[] {
  return row.map((value, j) => (value - (means[j] ?? 0)) / (stds[j] || 1));
}

export function softmax(logits: number[]): number[] {
  const max = Math.max(...logits);
  const exps = logits.map((value) => Math.exp(value - max));
  const sum = exps.reduce((s, v) => s + v, 0) || 1;
  return exps.map((value) => value / sum);
}

/** Standard normal CDF via Abramowitz-Stegun erf approximation. */
export function normalCdf(x: number): number {
  const z = x / Math.SQRT2;
  const sign = z < 0 ? -1 : 1;
  const ax = Math.abs(z);
  const t = 1 / (1 + 0.3275911 * ax);
  const erf =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) *
      Math.exp(-ax * ax);
  return 0.5 * (1 + sign * erf);
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function normalSample(rng: () => number): number {
  const u = Math.max(rng(), 1e-12);
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
