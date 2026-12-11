import type { HSERMConfig } from './config.js';
import { DEFAULT_HSERM_CONFIG } from './config.js';
import { dot, median } from './linalg.js';

export type KernelName = HSERMConfig['kernel'];

export interface KernelOptions {
  name?: KernelName;
  gamma?: number;
  degree?: number;
  c?: number;
  temporalDecay?: number;
  lookback?: number;
  pairWidth?: number;
}

function squaredDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    sum += d * d;
  }
  return sum;
}

/** Scale sequential coordinates so recent candles weigh more. Prefix pairs are [E, R]. */
export function temporallyScale(
  vector: ArrayLike<number>,
  lookback: number,
  decay: number,
  pairWidth = 2,
): number[] {
  const out = Array.from({ length: vector.length }, (_, i) => vector[i] ?? 0);
  const pairs = Math.min(lookback, Math.floor(vector.length / pairWidth));
  for (let k = 0; k < pairs; k++) {
    const weight = Math.sqrt(Math.exp(-decay * (lookback - 1 - k)));
    for (let p = 0; p < pairWidth; p++) {
      const idx = k * pairWidth + p;
      if (idx < out.length) out[idx]! *= weight;
    }
  }
  return out;
}

export function medianGamma(rows: number[][], sample = 80): number {
  if (rows.length < 2) return 1;
  const step = Math.max(1, Math.floor(rows.length / sample));
  const picked: number[][] = [];
  for (let i = 0; i < rows.length; i += step) picked.push(rows[i]!);
  const distances: number[] = [];
  for (let i = 0; i < picked.length; i++) {
    for (let j = i + 1; j < picked.length; j++) distances.push(squaredDistance(picked[i]!, picked[j]!));
  }
  const med = median(distances.filter((value) => value > 0));
  if (!(med > 0)) return 1;
  return 1 / (2 * med);
}

/**
 * Positive semidefinite kernels for the RKHS interpretation.
 * Polynomial kernel requires c >= 0 and integer degree >= 1.
 */
export class KernelSimilarity {
  readonly gamma: number;
  readonly name: KernelName;
  private readonly degree: number;
  private readonly c: number;
  private readonly decay: number;
  private readonly lookback: number;

  constructor(
    private readonly config: HSERMConfig = DEFAULT_HSERM_CONFIG,
    options: KernelOptions = {},
    gamma?: number,
  ) {
    this.name = options.name ?? config.kernel;
    this.gamma = gamma ?? options.gamma ?? config.rbfGamma ?? 1;
    this.degree = Math.max(1, Math.floor(options.degree ?? config.polynomialDegree));
    this.c = Math.max(0, options.c ?? config.polynomialC);
    this.decay = options.temporalDecay ?? config.temporalDecay;
    this.lookback = options.lookback ?? config.lookback;
  }

  private prepare(vector: ArrayLike<number>): number[] {
    if (this.name !== 'temporal') return Array.from({ length: vector.length }, (_, i) => vector[i] ?? 0);
    return temporallyScale(vector, this.lookback, this.decay, 2);
  }

  similarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
    const x = this.prepare(a);
    const y = this.prepare(b);
    if (this.name === 'linear') return dot(x, y);
    if (this.name === 'polynomial') {
      const base = this.config.polynomialGamma * dot(x, y) + this.c;
      return base ** this.degree;
    }
    if (this.name === 'temporal') {
      return Math.exp(-this.gamma * squaredDistance(x, y));
    }
    return Math.exp(-this.gamma * squaredDistance(x, y));
  }

  /** Nonnegative weight used for probability aggregation. */
  weight(a: ArrayLike<number>, b: ArrayLike<number>): number {
    const value = this.similarity(a, b);
    if (this.name === 'linear' || this.name === 'polynomial') return Math.max(0, value);
    return Math.max(0, value);
  }

  gram(rows: number[][]): number[][] {
    return rows.map((row) => rows.map((other) => this.similarity(row, other)));
  }
}
