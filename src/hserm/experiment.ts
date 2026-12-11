import { mergeHsermConfig, type HSERMConfig } from './config.js';
import { generateSyntheticFootprints } from './synthetic.js';
import { WalkForwardValidator } from './validation.js';

export interface SyntheticExperimentReport {
  seed: number;
  bars: number;
  lookback: number;
  target: HSERMConfig['target'];
  models: Array<{ model: string; scores: unknown }>;
  comparisons: unknown;
  regimes: unknown;
  note: string;
}

/** Reproducible synthetic walk-forward. Results describe the generator, not a live market. */
export function runSyntheticExperiment(options: { bars?: number; seed?: number; lookback?: number } = {}): SyntheticExperimentReport {
  const seed = options.seed ?? 7;
  const bars = generateSyntheticFootprints(options.bars ?? 520, seed);
  const config = mergeHsermConfig({
    lookback: options.lookback ?? 5,
    minTrain: 120,
    walkStep: 50,
    evalStride: 4,
    logisticSteps: 80,
    neighbors: 15,
    maxHistory: 400,
  });
  const validator = new WalkForwardValidator(config);
  const result = validator.evaluate(bars);
  const regimes = validator.regimeScores(bars, 'M4');
  return {
    seed,
    bars: bars.length,
    lookback: config.lookback,
    target: config.target,
    models: result.evaluations.map((item) => ({ model: item.model, scores: item.scores })),
    comparisons: result.comparisons,
    regimes,
    note: 'Synthetic generator results only. No historical footprint sample was evaluated. These numbers are not evidence of market predictability.',
  };
}
