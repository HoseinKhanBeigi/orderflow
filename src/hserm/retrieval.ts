import type { HSERMConfig } from './config.js';
import { DEFAULT_HSERM_CONFIG } from './config.js';
import { HilbertSpaceEmbedding } from './hilbert.js';
import { KernelSimilarity, medianGamma } from './kernels.js';
import { norm } from './linalg.js';
import { ProbabilityEstimator } from './probability.js';
import type { NeighborHit, NextCandleClass, Prediction } from './types.js';

export interface LibraryItem {
  index: number;
  vector: number[];
  label: NextCandleClass;
  displacement: number;
  /** Outcome candle index. Must be closed before the query timestamp. */
  outcomeIndex: number;
  trajectory?: number[];
}

/**
 * Historical retrieval. A sample is eligible only when its outcome candle
 * has already closed at the prediction timestamp.
 */
export class TrajectoryRetriever {
  private readonly hilbert: HilbertSpaceEmbedding;
  private readonly estimator: ProbabilityEstimator;
  private library: LibraryItem[] = [];
  private kernel: KernelSimilarity;

  constructor(private readonly config: HSERMConfig = DEFAULT_HSERM_CONFIG) {
    this.hilbert = new HilbertSpaceEmbedding(config);
    this.estimator = new ProbabilityEstimator(config.minSimilarity, config.minSimilarityMass);
    this.kernel = new KernelSimilarity(config);
  }

  setLibrary(items: LibraryItem[]): void {
    this.library = items.slice();
    if (this.config.rbfGamma == null && items.length) {
      this.kernel = new KernelSimilarity(this.config, {}, medianGamma(items.map((item) => item.vector)));
    }
  }

  eligible(queryIndex: number): LibraryItem[] {
    const oldest = Math.max(0, queryIndex - this.config.maxHistory);
    return this.library.filter(
      (item) => item.outcomeIndex <= queryIndex && item.index <= queryIndex - 1 && item.index >= oldest,
    );
  }

  private distance(a: number[], b: number[]): number {
    return this.hilbert.distance(a, b, Array.from({ length: a.length }, () => 1));
  }

  neighbors(
    query: number[],
    queryIndex: number,
    mode: HSERMConfig['retrievalMode'] = this.config.retrievalMode,
    queryTrajectory?: number[],
  ): NeighborHit[] {
    const pool = this.eligible(queryIndex);
    if (!pool.length) return [];

    if (mode === 'knn') {
      const ranked = pool
        .map((item) => ({ item, distance: this.distance(query, item.vector) }))
        .sort((a, b) => a.distance - b.distance)
        .slice(0, this.config.neighbors);
      return ranked.map(({ item, distance }) => {
        const cosine = Math.max(0, this.hilbert.cosine(query, item.vector, Array.from({ length: query.length }, () => 1)));
        return {
          index: item.index,
          similarity: cosine / (1 + distance),
          distance,
          label: item.label,
          displacement: item.displacement,
        };
      });
    }

    if (mode === 'trajectory') {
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
          displacement: item.displacement,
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
        displacement: item.displacement,
      };
    });
  }

  predict(
    query: number[],
    queryIndex: number,
    model: string,
    mode: HSERMConfig['retrievalMode'] = this.config.retrievalMode,
    queryTrajectory?: number[],
  ): Prediction {
    const pool = this.eligible(queryIndex);
    const prior = this.estimator.prior(pool.map((item) => item.label));
    const hits = this.neighbors(query, queryIndex, mode, queryTrajectory);
    if (mode === 'kernel' || mode === 'trajectory') {
      hits.sort((a, b) => b.similarity - a.similarity);
    }
    const chosen = mode === 'knn' ? hits : hits.slice(0, Math.max(this.config.neighbors * 4, this.config.neighbors));
    return this.estimator.fromNeighbors(chosen, prior, queryIndex, model);
  }

  kernelMatrix(limit = 24): number[][] {
    const sample = this.library.slice(-limit);
    return this.kernel.gram(sample.map((item) => item.vector));
  }
}
