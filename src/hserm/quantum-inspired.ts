import type { ClassProbabilities, NextCandleClass } from './types.js';
import { normalizeProbabilities } from './probability.js';

export interface AmplitudeState {
  alphaUp: number;
  betaDown: number;
  gammaNeutral: number;
  probabilities: ClassProbabilities;
}

/**
 * Encode classical probabilities as real amplitudes.
 * This is a change of representation, not evidence of quantum advantage.
 */
export function amplitudesFromProbabilities(probabilities: ClassProbabilities): AmplitudeState {
  const p = normalizeProbabilities(probabilities);
  return {
    alphaUp: Math.sqrt(p.up),
    betaDown: Math.sqrt(p.down),
    gammaNeutral: Math.sqrt(p.neutral),
    probabilities: {
      up: p.up,
      down: p.down,
      neutral: p.neutral,
    },
  };
}

export function probabilitiesFromAmplitudes(state: AmplitudeState): ClassProbabilities {
  return normalizeProbabilities({
    up: state.alphaUp ** 2,
    down: state.betaDown ** 2,
    neutral: state.gammaNeutral ** 2,
  });
}

const BASIS: Record<NextCandleClass, [number, number, number]> = {
  DOWN: [1, 0, 0],
  NEUTRAL: [0, 1, 0],
  UP: [0, 0, 1],
};

/**
 * Mixed state from neighbor outcomes.
 * For orthogonal outcome projectors, Tr(ρ Π_c) equals the classical weighted frequency.
 */
export function densityMatrix(
  labels: NextCandleClass[],
  weights: number[],
): { matrix: number[][]; probabilities: ClassProbabilities; equivalentToClassical: true } {
  const matrix = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  let mass = 0;
  for (let i = 0; i < labels.length; i++) {
    const weight = Math.max(0, weights[i] ?? 0);
    const basis = BASIS[labels[i]!];
    mass += weight;
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) matrix[r]![c]! += weight * basis[r]! * basis[c]!;
    }
  }
  if (mass > 0) {
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) matrix[r]![c]! /= mass;
  }
  return {
    matrix,
    probabilities: normalizeProbabilities({
      down: matrix[0]![0]!,
      neutral: matrix[1]![1]!,
      up: matrix[2]![2]!,
    }),
    equivalentToClassical: true,
  };
}

/** Project class probability Tr(ρ |c⟩⟨c|). */
export function projectClass(matrix: number[][], label: NextCandleClass): number {
  const index = label === 'DOWN' ? 0 : label === 'NEUTRAL' ? 1 : 2;
  return matrix[index]![index]!;
}

/**
 * Complex embedding whose phase is the effort–response angle.
 * The returned vector is the real representation [Re z, Im z, ...].
 * Interference is not defined or used.
 */
export function complexEmbedding(efforts: number[], responses: number[]): number[] {
  const out: number[] = [];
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

/** Classical outer-product features of effort and response sequences. */
export function tensorProductFeatures(efforts: number[], responses: number[]): number[] {
  const out: number[] = [];
  for (const effort of efforts) {
    for (const response of responses) out.push(effort * response);
  }
  return out;
}
