import type { HSERMConfig } from './config.js';
import { DEFAULT_HSERM_CONFIG } from './config.js';
import { dot, norm, wrapAngle } from './linalg.js';
import type { EffortResponseHypothesis } from './types.js';

export interface HilbertGeometry {
  magnitude: number;
  direction: number;
  innerProduct: number;
  cosine: number;
  distance: number;
  orthogonal: boolean;
  projection: number[];
  orientationChange: number;
}

/** Real Hilbert space geometry for effort–response vectors. */
export class HilbertSpaceEmbedding {
  constructor(private readonly config: HSERMConfig = DEFAULT_HSERM_CONFIG) {}

  weightsFor(dim: number): number[] {
    const weights = Array<number>(dim).fill(1);
    for (let i = 0; i < dim; i++) {
      weights[i] = i % 2 === 0 ? this.config.effortWeight : this.config.responseWeight;
    }
    return weights;
  }

  innerProduct(a: ArrayLike<number>, b: ArrayLike<number>, weights?: number[]): number {
    const n = Math.min(a.length, b.length);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const w = weights?.[i] ?? (i % 2 === 0 ? this.config.effortWeight : this.config.responseWeight);
      sum += w * (a[i] ?? 0) * (b[i] ?? 0);
    }
    return sum;
  }

  magnitude(a: ArrayLike<number>, weights?: number[]): number {
    return Math.sqrt(Math.max(0, this.innerProduct(a, a, weights)));
  }

  distance(a: ArrayLike<number>, b: ArrayLike<number>, weights?: number[]): number {
    const n = Math.min(a.length, b.length);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const w = weights?.[i] ?? (i % 2 === 0 ? this.config.effortWeight : this.config.responseWeight);
      const d = (a[i] ?? 0) - (b[i] ?? 0);
      sum += w * d * d;
    }
    return Math.sqrt(Math.max(0, sum));
  }

  cosine(a: ArrayLike<number>, b: ArrayLike<number>, weights?: number[]): number {
    const na = this.magnitude(a, weights);
    const nb = this.magnitude(b, weights);
    if (na < 1e-12 || nb < 1e-12) return 0;
    return this.innerProduct(a, b, weights) / (na * nb);
  }

  project(vector: number[], onto: number[], weights?: number[]): number[] {
    const denom = this.innerProduct(onto, onto, weights);
    if (denom < 1e-15) return onto.map(() => 0);
    const scale = this.innerProduct(vector, onto, weights) / denom;
    return onto.map((value) => scale * value);
  }

  isOrthogonal(a: ArrayLike<number>, b: ArrayLike<number>, tol = 1e-8, weights?: number[]): boolean {
    return Math.abs(this.innerProduct(a, b, weights)) <= tol;
  }

  direction(effort: number, response: number): number {
    return Math.atan2(response, effort);
  }

  orientationChange(previous: [number, number], current: [number, number]): number {
    return wrapAngle(this.direction(current[0], current[1]) - this.direction(previous[0], previous[1]));
  }

  describe(current: number[], reference: number[], previous?: number[]): HilbertGeometry {
    const projection = this.project(current, reference);
    const orientationChange =
      previous && previous.length >= 2 && current.length >= 2
        ? this.orientationChange([previous[0]!, previous[1]!], [current[0]!, current[1]!])
        : 0;
    const cosine = this.cosine(current, reference);
    return {
      magnitude: this.magnitude(current),
      direction: current.length >= 2 ? this.direction(current[0]!, current[1]!) : 0,
      innerProduct: this.innerProduct(current, reference),
      cosine,
      distance: this.distance(current, reference),
      orthogonal: this.isOrthogonal(current, reference, 1e-6),
      projection,
      orientationChange,
    };
  }

  /** Unit coordinates are not required; this is the Euclidean check used by tests. */
  euclideanInner(a: number[], b: number[]): number {
    return dot(a, b);
  }

  euclideanNorm(a: number[]): number {
    return norm(a);
  }
}

export function hypothesisNote(label: EffortResponseHypothesis): string {
  return `${label} is a liquidity-condition hypothesis, not an observation of hidden liquidity.`;
}
