import type { HSERMConfig } from './config.js';
import { DEFAULT_HSERM_CONFIG } from './config.js';
import { KernelSimilarity, medianGamma } from './kernels.js';
import {
  eigenvalues,
  invert,
  matmul,
  matvec,
  ridgeFit,
  ridgeOperator,
  symmetricEigen,
  transpose,
  type ComplexEigen,
  zeros,
} from './linalg.js';
import { classifyDisplacement } from './targets.js';
import { normalCdf } from './linalg.js';
import type { ClassProbabilities, SequentialState } from './types.js';

export interface SpectralMode {
  eigenvalue: ComplexEigen;
  magnitude: number;
  kind: 'persistent' | 'decaying' | 'expanding' | 'oscillatory';
}

export interface EvolutionFit {
  operator: number[][];
  unitary: false;
  residualScale: number;
  displacementBeta: number[];
  modes: SpectralMode[];
}

function modeKind(value: ComplexEigen): SpectralMode['kind'] {
  const magnitude = Math.hypot(value.re, value.im);
  if (Math.abs(value.im) > 1e-3) return 'oscillatory';
  if (magnitude > 1.05) return 'expanding';
  if (magnitude < 0.95) return 'decaying';
  return 'persistent';
}

export function describeModes(values: ComplexEigen[]): SpectralMode[] {
  return values.map((eigenvalue) => ({
    eigenvalue,
    magnitude: Math.hypot(eigenvalue.re, eigenvalue.im),
    kind: modeKind(eigenvalue),
  }));
}

function columnsFromStates(states: SequentialState[], indices: number[]): number[][] {
  return indices.map((index) => states[index]!.vector.slice());
}

/** Dynamic mode decomposition on sequential-state snapshots. */
export function dynamicModeDecomposition(current: number[][], next: number[][], rank = 6): {
  operator: number[][];
  eigenvalues: ComplexEigen[];
} {
  if (!current.length) return { operator: [], eigenvalues: [] };
  const dim = current[0]!.length;
  const samples = current.length;
  const gram = zeros(dim);
  for (let s = 0; s < samples; s++) {
    for (let i = 0; i < dim; i++) {
      for (let j = 0; j < dim; j++) gram[i]![j]! += current[s]![i]! * current[s]![j]!;
    }
  }
  const eigen = symmetricEigen(gram);
  const r = Math.max(1, Math.min(rank, dim, samples));
  const modes = eigen.values.slice(0, r).map((value, col) => ({
    sigma: Math.sqrt(Math.max(value, 0)),
    vector: eigen.vectors.map((row) => row[col] ?? 0),
  })).filter((mode) => mode.sigma > 1e-8);

  const reduced = zeros(modes.length);
  for (let a = 0; a < modes.length; a++) {
    for (let b = 0; b < modes.length; b++) {
      let sum = 0;
      for (let s = 0; s < samples; s++) {
        let left = 0;
        let right = 0;
        for (let i = 0; i < dim; i++) {
          left += modes[a]!.vector[i]! * next[s]![i]!;
          right += modes[b]!.vector[i]! * current[s]![i]!;
        }
        sum += left * right;
      }
      reduced[a]![b] = sum / (modes[b]!.sigma * modes[b]!.sigma * Math.max(1, samples));
    }
  }
  return { operator: reduced, eigenvalues: eigenvalues(reduced) };
}

function dictionary(vector: number[]): number[] {
  const clipped = vector.slice(0, 8);
  const out = [1, ...clipped];
  for (const value of clipped) out.push(value * value);
  return out;
}

/** Extended DMD with a polynomial dictionary. */
export function extendedDmd(current: number[][], next: number[][], lambda: number): {
  operator: number[][];
  eigenvalues: ComplexEigen[];
} {
  const x = current.map(dictionary);
  const y = next.map(dictionary);
  const operator = ridgeOperator(x, y, lambda);
  return { operator, eigenvalues: eigenvalues(operator) };
}

/** Kernel Koopman approximation on a capped sample. */
export function kernelKoopman(current: number[][], next: number[][], lambda: number, cap = 48): {
  operator: number[][];
  eigenvalues: ComplexEigen[];
} {
  const n = Math.min(cap, current.length);
  const x = current.slice(-n);
  const y = next.slice(-n);
  if (x.length < 3) return { operator: [], eigenvalues: [] };
  const kernel = new KernelSimilarity(DEFAULT_HSERM_CONFIG, { name: 'rbf' }, medianGamma(x));
  const gram = kernel.gram(x);
  for (let i = 0; i < gram.length; i++) gram[i]![i]! += lambda;
  const cross = x.map((row, i) => y.map((other) => kernel.similarity(row, other)));
  void iGuard(cross);
  const inv = invert(gram);
  const operator = matmul(inv, transpose(cross));
  return { operator, eigenvalues: eigenvalues(operator) };
}

function iGuard(matrix: number[][]): number {
  return matrix.length;
}

export class EvolutionOperator {
  private fitState: EvolutionFit | null = null;

  constructor(private readonly config: HSERMConfig = DEFAULT_HSERM_CONFIG) {}

  get fit(): EvolutionFit | null {
    return this.fitState;
  }

  /**
   * Fit Ψ(t+1) ≈ U Ψ(t) with ridge regularization.
   * U is not constrained to be unitary.
   */
  fitTransitions(
    states: SequentialState[],
    indices: number[],
    displacements: number[],
  ): EvolutionFit {
    const current: number[][] = [];
    const next: number[][] = [];
    const rows: number[][] = [];
    const targets: number[] = [];
    for (let k = 0; k < indices.length; k++) {
      const index = indices[k]!;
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
      const predicted = matvec(operator, current[s]!);
      for (let i = 0; i < predicted.length; i++) {
        residual += (predicted[i]! - next[s]![i]!) ** 2;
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
      modes: describeModes(spectrum),
    };
    return this.fitState;
  }

  predictState(vector: number[]): number[] {
    if (!this.fitState?.operator.length) return vector.slice();
    return matvec(this.fitState.operator, vector);
  }

  predictDisplacement(vector: number[]): number {
    const beta = this.fitState?.displacementBeta ?? [0];
    const row = [1, ...vector];
    let sum = 0;
    for (let i = 0; i < beta.length; i++) sum += (beta[i] ?? 0) * (row[i] ?? 0);
    return sum;
  }

  probabilities(vector: number[], atr: number): { probabilities: ClassProbabilities; expected: number } {
    const expected = this.predictDisplacement(vector);
    const scale = Math.max(1e-6, (this.fitState?.residualScale ?? 1) * Math.max(atr, 1e-6));
    const band = this.config.neutralAtrThreshold * atr;
    const up = 1 - normalCdf((band - expected) / scale);
    const down = normalCdf((-band - expected) / scale);
    const neutral = Math.max(0, 1 - up - down);
    const sum = up + down + neutral || 1;
    return {
      probabilities: { down: down / sum, neutral: neutral / sum, up: up / sum },
      expected,
    };
  }

  analyze(states: SequentialState[], indices: number[]): {
    dmd: ComplexEigen[];
    edmd: ComplexEigen[];
    kernel: ComplexEigen[];
  } {
    const usable = indices.filter((index) => states[index]?.valid && states[index + 1]?.valid);
    const current = columnsFromStates(states, usable);
    const next = usable.map((index) => states[index + 1]!.vector);
    return {
      dmd: dynamicModeDecomposition(current, next).eigenvalues,
      edmd: extendedDmd(current, next, this.config.ridgeLambda).eigenvalues,
      kernel: kernelKoopman(current, next, this.config.ridgeLambda).eigenvalues,
    };
  }

  classifyExpected(expected: number, atr: number) {
    return classifyDisplacement(expected, atr, this.config.neutralAtrThreshold);
  }
}
