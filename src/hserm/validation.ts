import type { HSERMConfig } from './config.js';
import { DEFAULT_HSERM_CONFIG, embargoBars, mergeHsermConfig } from './config.js';
import { FootprintData } from './footprint-data.js';
import { mcNemar, scorePredictions, type ScoreReport } from './metrics.js';
import { fitModels, predictModel, prepareSeries, type ModelId, type PreparedSeries } from './models.js';
import type { HsermBarInput, NextCandleClass, Prediction } from './types.js';

export interface ModelEvaluation {
  model: ModelId;
  scores: ScoreReport;
  predictions: Prediction[];
  labels: NextCandleClass[];
  indices: number[];
}

export interface WalkForwardResult {
  target: HSERMConfig['target'];
  lookback: number;
  evaluations: ModelEvaluation[];
  comparisons: Array<{
    baseline: ModelId;
    candidate: ModelId;
    statistic: number;
    pValue: number;
  }>;
  note: string;
}

const MODELS: ModelId[] = ['M0', 'M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9'];

function regimeOf(series: PreparedSeries, index: number): 'high-vol' | 'low-vol' | 'unknown' {
  const current = series.points[index]?.atrKnown;
  if (current == null || !Number.isFinite(current)) return 'unknown';
  const prior: number[] = [];
  for (let i = Math.max(0, index - 50); i < index; i++) {
    const value = series.points[i]?.atrKnown;
    if (value != null && Number.isFinite(value)) prior.push(value);
  }
  if (prior.length < 8) return 'unknown';
  const sorted = prior.slice().sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  return current >= median ? 'high-vol' : 'low-vol';
}

/**
 * Chronological evaluation.
 * Features at t use completed candles through t.
 * A library sample is used only after its outcome candle has closed.
 * Normalization and expected-response coefficients are fit on the training prefix.
 */
export class WalkForwardValidator {
  constructor(private readonly config: HSERMConfig = DEFAULT_HSERM_CONFIG) {}

  evaluate(
    input: FootprintData | HsermBarInput[],
    options: { models?: ModelId[]; config?: Partial<HSERMConfig> } = {},
  ): WalkForwardResult {
    const config = mergeHsermConfig({ ...this.config, ...options.config });
    const series = prepareSeries(input, config);
    const models = options.models ?? MODELS;
    const predictions = new Map<ModelId, Prediction[]>();
    const labelsByModel = new Map<ModelId, NextCandleClass[]>();
    const indicesByModel = new Map<ModelId, number[]>();
    for (const model of models) {
      predictions.set(model, []);
      labelsByModel.set(model, []);
      indicesByModel.set(model, []);
    }

    const embargo = embargoBars(config);
    let fitted = fitModels(series, Math.min(series.bars.length, config.minTrain), config);
    let lastFit = config.minTrain;

    const lastIndex = series.bars.length - 2;
    for (let index = config.minTrain + embargo; index <= lastIndex; index += Math.max(1, config.evalStride)) {
      if (!series.states[index]?.valid || !series.labels[index]) continue;
      if (index - lastFit >= config.walkStep) {
        fitted = fitModels(series, index, config);
        lastFit = index;
      }
      const label = series.labels[index]!.label;
      for (const model of models) {
        const prediction = predictModel(series, fitted, index, model);
        predictions.get(model)!.push(prediction);
        labelsByModel.get(model)!.push(label);
        indicesByModel.get(model)!.push(index);
      }
    }

    const evaluations: ModelEvaluation[] = models.map((model) => {
      const preds = predictions.get(model)!;
      const labels = labelsByModel.get(model)!;
      return {
        model,
        scores: scorePredictions(preds, labels),
        predictions: preds,
        labels,
        indices: indicesByModel.get(model)!,
      };
    });

    const byId = new Map(evaluations.map((item) => [item.model, item]));
    const comparisons: WalkForwardResult['comparisons'] = [];
    const baseline = byId.get('M4');
    if (baseline) {
      for (const candidateId of ['M5', 'M6', 'M7', 'M8', 'M9'] as ModelId[]) {
        const candidate = byId.get(candidateId);
        if (!candidate) continue;
        const test = mcNemar(baseline.predictions, candidate.predictions, baseline.labels);
        comparisons.push({
          baseline: 'M4',
          candidate: candidateId,
          statistic: test.statistic,
          pValue: test.pValue,
        });
      }
    }

    return {
      target: config.target,
      lookback: config.lookback,
      evaluations,
      comparisons,
      note: 'Scores are computed only for the supplied series. They are not market-performance claims.',
    };
  }

  regimeScores(input: FootprintData | HsermBarInput[], model: ModelId = 'M4'): Record<string, ScoreReport> {
    const result = this.evaluate(input, { models: [model] });
    const series = prepareSeries(input, this.config);
    const evaluation = result.evaluations[0];
    const buckets: Record<string, { predictions: Prediction[]; labels: NextCandleClass[] }> = {
      'high-vol': { predictions: [], labels: [] },
      'low-vol': { predictions: [], labels: [] },
      unknown: { predictions: [], labels: [] },
    };
    if (!evaluation) return {};
    evaluation.indices.forEach((index, i) => {
      const key = regimeOf(series, index);
      buckets[key]!.predictions.push(evaluation.predictions[i]!);
      buckets[key]!.labels.push(evaluation.labels[i]!);
    });
    const out: Record<string, ScoreReport> = {};
    for (const [key, bucket] of Object.entries(buckets)) out[key] = scorePredictions(bucket.predictions, bucket.labels);
    return out;
  }

  lookbackSensitivity(input: FootprintData | HsermBarInput[], model: ModelId = 'M6'): Array<{ lookback: number; scores: ScoreReport }> {
    return this.config.lookbacks.map((lookback) => {
      const result = this.evaluate(input, { models: [model], config: { lookback } });
      return { lookback, scores: result.evaluations[0]!.scores };
    });
  }

  kernelSensitivity(input: FootprintData | HsermBarInput[]): Array<{ kernel: HSERMConfig['kernel']; scores: ScoreReport }> {
    const kernels: HSERMConfig['kernel'][] = ['linear', 'polynomial', 'rbf', 'temporal'];
    return kernels.map((kernel) => {
      const result = this.evaluate(input, { models: ['M6'], config: { kernel } });
      return { kernel, scores: result.evaluations[0]!.scores };
    });
  }

  ablation(input: FootprintData | HsermBarInput[]): Record<string, ScoreReport> {
    const variants: Array<{ name: string; config: Partial<HSERMConfig> }> = [
      { name: 'full-sequential', config: {} },
      { name: 'without-magnitude', config: { includeMagnitude: false } },
      { name: 'lookback-3', config: { lookback: 3 } },
    ];
    const out: Record<string, ScoreReport> = {};
    for (const variant of variants) {
      const result = this.evaluate(input, { models: ['M4'], config: variant.config });
      out[variant.name] = result.evaluations[0]!.scores;
    }
    return out;
  }
}
