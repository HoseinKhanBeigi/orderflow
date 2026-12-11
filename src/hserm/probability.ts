import type { ClassProbabilities, NeighborHit, NextCandleClass, Prediction } from './types.js';
import { classFromIndex } from './targets.js';

export function emptyProbabilities(): ClassProbabilities {
  return { down: 1 / 3, neutral: 1 / 3, up: 1 / 3 };
}

export function normalizeProbabilities(p: ClassProbabilities): ClassProbabilities {
  const down = Math.max(0, p.down);
  const neutral = Math.max(0, p.neutral);
  const up = Math.max(0, p.up);
  const sum = down + neutral + up;
  if (!(sum > 0)) return emptyProbabilities();
  return { down: down / sum, neutral: neutral / sum, up: up / sum };
}

export function argmaxClass(p: ClassProbabilities): NextCandleClass {
  if (p.up >= p.down && p.up >= p.neutral) return 'UP';
  if (p.down >= p.neutral) return 'DOWN';
  return 'NEUTRAL';
}

export function entropy(p: ClassProbabilities): number {
  const values = [p.down, p.neutral, p.up];
  let sum = 0;
  for (const value of values) {
    if (value > 0) sum -= value * Math.log(value);
  }
  return sum / Math.log(3);
}

export function probabilitiesFromArray(values: number[]): ClassProbabilities {
  return normalizeProbabilities({
    down: values[0] ?? 0,
    neutral: values[1] ?? 0,
    up: values[2] ?? 0,
  });
}

export class ProbabilityEstimator {
  constructor(
    private readonly minSimilarity = 0.05,
    private readonly minMass = 0.25,
  ) {}

  prior(labels: NextCandleClass[]): ClassProbabilities {
    const counts = { DOWN: 1, NEUTRAL: 1, UP: 1 };
    for (const label of labels) counts[label] += 1;
    const total = counts.DOWN + counts.NEUTRAL + counts.UP;
    return { down: counts.DOWN / total, neutral: counts.NEUTRAL / total, up: counts.UP / total };
  }

  fromNeighbors(
    neighbors: NeighborHit[],
    prior: ClassProbabilities,
    index: number,
    model: string,
  ): Prediction {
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
        model,
      };
    }
    const probabilities = { down: 0, neutral: 0, up: 0 };
    let displacement = 0;
    for (const hit of usable) {
      if (hit.label === 'DOWN') probabilities.down += hit.similarity;
      else if (hit.label === 'NEUTRAL') probabilities.neutral += hit.similarity;
      else probabilities.up += hit.similarity;
      displacement += hit.similarity * hit.displacement;
    }
    const normalized = normalizeProbabilities(probabilities);
    const expected = displacement / mass;
    const variance =
      usable.reduce((sum, hit) => sum + hit.similarity * (hit.displacement - expected) ** 2, 0) / mass;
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
      model,
    };
  }

  fromScores(values: number[], index: number, model: string, expectedDisplacement = 0): Prediction {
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
      model,
    };
  }
}

export function className(index: number): NextCandleClass {
  return classFromIndex(index);
}
