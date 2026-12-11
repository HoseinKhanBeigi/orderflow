import type { TargetKind } from './types.js';

export const HSERM_LOOKBACKS = [3, 5, 10, 20, 50] as const;

export interface HSERMConfig {
  epsilon: number;
  atrLookback: number;
  minAtrBars: number;
  lookback: number;
  lookbacks: readonly number[];
  effortWeight: number;
  responseWeight: number;
  flatEffort: number;
  weakResponseAtr: number;
  strongEffort: number;
  neutralAtrThreshold: number;
  target: TargetKind;
  neighbors: number;
  minSimilarity: number;
  minSimilarityMass: number;
  kernel: 'linear' | 'polynomial' | 'rbf' | 'temporal';
  polynomialDegree: number;
  polynomialC: number;
  polynomialGamma: number;
  rbfGamma: number | null;
  temporalDecay: number;
  ridgeLambda: number;
  expectedResponseLambda: number;
  includeMagnitude: boolean;
  retrievalMode: 'knn' | 'kernel' | 'trajectory';
  minTrain: number;
  walkStep: number;
  evalStride: number;
  embargo: number | null;
  maxHistory: number;
  randomSeed: number;
  spatialHalfWidth: number;
  calibrationBins: number;
  logisticSteps: number;
  logisticRate: number;
}

export const DEFAULT_HSERM_CONFIG: HSERMConfig = {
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
  target: 'structural',
  neighbors: 25,
  minSimilarity: 0.05,
  minSimilarityMass: 0.25,
  kernel: 'rbf',
  polynomialDegree: 2,
  polynomialC: 1,
  polynomialGamma: 1,
  rbfGamma: null,
  temporalDecay: 0.15,
  ridgeLambda: 1,
  expectedResponseLambda: 1,
  includeMagnitude: true,
  retrievalMode: 'kernel',
  minTrain: 160,
  walkStep: 40,
  evalStride: 2,
  embargo: null,
  maxHistory: 1200,
  randomSeed: 7,
  spatialHalfWidth: 8,
  calibrationBins: 10,
  logisticSteps: 180,
  logisticRate: 0.15,
};

export function mergeHsermConfig(partial: Partial<HSERMConfig> = {}): HSERMConfig {
  return { ...DEFAULT_HSERM_CONFIG, ...partial };
}

export function embargoBars(config: HSERMConfig): number {
  return config.embargo == null ? config.lookback : config.embargo;
}
