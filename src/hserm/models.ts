import type { HSERMConfig } from './config.js';
import { DEFAULT_HSERM_CONFIG, mergeHsermConfig } from './config.js';
import { EffortResponseEncoder } from './effort-response.js';
import { expectedResponseAt, fitExpectedResponse, unexpectedResponseAt, type ExpectedResponseModel } from './expected-response.js';
import { EvolutionOperator } from './evolution.js';
import { FootprintData } from './footprint-data.js';
import { columnMeans, columnStd, softmax, standardizeRow } from './linalg.js';
import { ProbabilityEstimator } from './probability.js';
import { amplitudesFromProbabilities, complexEmbedding, probabilitiesFromAmplitudes } from './quantum-inspired.js';
import { SequentialStateEncoder, trajectoryAt } from './sequential-state.js';
import { encodeSpatiotemporal } from './spatiotemporal.js';
import { classIndex, labelAt } from './targets.js';
import { TrajectoryRetriever, type LibraryItem } from './retrieval.js';
import { KernelSimilarity, medianGamma } from './kernels.js';
import type {
  EffortResponsePoint,
  HsermBar,
  HsermBarInput,
  LabeledOutcome,
  Prediction,
  SequentialState,
} from './types.js';

export interface PreparedSeries {
  bars: HsermBar[];
  points: EffortResponsePoint[];
  states: SequentialState[];
  labels: Array<LabeledOutcome | null>;
}

export function prepareSeries(
  input: FootprintData | HsermBarInput[] | HsermBar[],
  config: HSERMConfig,
): PreparedSeries {
  const data = input instanceof FootprintData ? input : new FootprintData(input as HsermBarInput[]);
  const encoder = new EffortResponseEncoder(config);
  const points = encoder.encode(data);
  const states = new SequentialStateEncoder(config).encode(points, config.lookback);
  const labels = data.bars.map((_, index) => labelAt(data.bars, points, index, config));
  return { bars: data.bars, points, states, labels };
}

function finiteRow(row: number[]): number[] {
  return row.map((value) => (Number.isFinite(value) ? value : 0));
}

function priceFeatures(series: PreparedSeries, index: number, lookback: number): number[] {
  const out: number[] = [];
  for (let k = lookback - 1; k >= 0; k--) {
    const point = series.points[index - k];
    out.push(point && Number.isFinite(point.structuralResponseAtr) ? point.structuralResponseAtr : 0);
  }
  return out;
}

function deltaFeatures(series: PreparedSeries, index: number, lookback: number): number[] {
  const out: number[] = [];
  for (let k = lookback - 1; k >= 0; k--) {
    const point = series.points[index - k];
    out.push(point?.effort ?? 0, Math.log1p(point?.absDelta ?? 0));
  }
  return out;
}

function currentFeatures(series: PreparedSeries, index: number): number[] {
  const point = series.points[index]!;
  return [point.effort, point.response, Math.log1p(point.absDelta), Math.log1p(point.volume)];
}

function sequentialFeatures(series: PreparedSeries, index: number, unexpected: number): number[] {
  const state = series.states[index]!;
  const point = series.points[index]!;
  return finiteRow([
    ...state.vector,
    ...state.magnitude,
    unexpected,
    point.effectiveness,
    point.structuralResponseAtr,
    point.magnitude,
    point.angle,
  ]);
}

interface SoftmaxModel {
  weights: number[][];
  means: number[];
  stds: number[];
}

function fitSoftmax(rows: number[][], labels: number[], steps: number, rate: number, lambda = 0.01): SoftmaxModel {
  const means = columnMeans(rows);
  const stds = columnStd(rows, means);
  const scaled = rows.map((row) => [1, ...standardizeRow(row, means, stds)]);
  const p = scaled[0]?.length ?? 1;
  const weights = Array.from({ length: 3 }, () => Array<number>(p).fill(0));
  if (!scaled.length) return { weights, means, stds };
  for (let step = 0; step < steps; step++) {
    const grad = weights.map((row) => row.map(() => 0));
    for (let i = 0; i < scaled.length; i++) {
      const x = scaled[i]!;
      const logits = weights.map((w) => w.reduce((sum, value, j) => sum + value * (x[j] ?? 0), 0));
      const probs = softmax(logits);
      for (let c = 0; c < 3; c++) {
        const error = (probs[c] ?? 0) - (labels[i] === c ? 1 : 0);
        for (let j = 0; j < p; j++) grad[c]![j]! += error * (x[j] ?? 0);
      }
    }
    const lr = rate / (1 + step / 40);
    for (let c = 0; c < 3; c++) {
      for (let j = 0; j < p; j++) {
        const penalty = j === 0 ? 0 : lambda * weights[c]![j]!;
        weights[c]![j]! -= lr * (grad[c]![j]! / scaled.length + penalty);
      }
    }
  }
  return { weights, means, stds };
}

function predictSoftmax(model: SoftmaxModel, row: number[]): number[] {
  const x = [1, ...standardizeRow(row, model.means, model.stds)];
  const logits = model.weights.map((w) => w.reduce((sum, value, j) => sum + value * (x[j] ?? 0), 0));
  return softmax(logits);
}

export type ModelId = 'M0' | 'M1' | 'M2' | 'M3' | 'M4' | 'M5' | 'M6' | 'M7' | 'M8' | 'M9';

export interface FittedModels {
  config: HSERMConfig;
  trainEnd: number;
  expected: ExpectedResponseModel;
  prior: number[];
  softmax: Partial<Record<ModelId, SoftmaxModel>>;
  evolution: EvolutionOperator;
  gamma: number;
}

function trainIndices(series: PreparedSeries, endExclusive: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < endExclusive; i++) {
    if (!series.states[i]?.valid) continue;
    if (!series.labels[i]) continue;
    if (i + 1 > endExclusive) continue;
    out.push(i);
  }
  return out;
}

export function fitModels(series: PreparedSeries, trainEnd: number, config: HSERMConfig = DEFAULT_HSERM_CONFIG): FittedModels {
  const indices = trainIndices(series, trainEnd);
  const expected = fitExpectedResponse(series.points, indices, config);
  const labels = indices.map((index) => classIndex(series.labels[index]!.label));
  const counts = [1, 1, 1];
  for (const label of labels) counts[label]! += 1;
  const total = counts.reduce((s, v) => s + v, 0);
  const prior = counts.map((value) => value / total);

  const collect = (builder: (index: number) => number[]) => indices.map((index) => finiteRow(builder(index)));
  const softmax: Partial<Record<ModelId, SoftmaxModel>> = {
    M1: fitSoftmax(collect((index) => priceFeatures(series, index, config.lookback)), labels, config.logisticSteps, config.logisticRate),
    M2: fitSoftmax(collect((index) => deltaFeatures(series, index, config.lookback)), labels, config.logisticSteps, config.logisticRate),
    M3: fitSoftmax(collect((index) => currentFeatures(series, index)), labels, config.logisticSteps, config.logisticRate),
    M4: fitSoftmax(
      collect((index) => sequentialFeatures(series, index, unexpectedResponseAt(series.points, index, expected, config))),
      labels,
      config.logisticSteps,
      config.logisticRate,
    ),
  };

  const evolution = new EvolutionOperator(config);
  evolution.fitTransitions(
    series.states,
    indices,
    indices.map((index) => series.labels[index]!.displacement),
  );

  const retrievalRows = indices.map((index) =>
    sequentialFeatures(series, index, unexpectedResponseAt(series.points, index, expected, config)),
  );
  return {
    config,
    trainEnd,
    expected,
    prior,
    softmax,
    evolution,
    gamma: config.rbfGamma ?? medianGamma(retrievalRows),
  };
}

function libraryFor(
  series: PreparedSeries,
  fitted: FittedModels,
  queryIndex: number,
  builder: (index: number) => number[],
  trajectory = false,
): LibraryItem[] {
  const items: LibraryItem[] = [];
  const start = Math.max(0, queryIndex - fitted.config.maxHistory);
  for (let index = start; index <= queryIndex - 1; index++) {
    if (!series.states[index]?.valid || !series.labels[index]) continue;
    if (index + 1 > queryIndex) continue;
    const item: LibraryItem = {
      index,
      vector: finiteRow(builder(index)),
      label: series.labels[index]!.label,
      displacement: series.labels[index]!.displacement,
      outcomeIndex: index + 1,
    };
    if (trajectory) {
      const feat = trajectoryAt(series.points, series.states, index);
      item.trajectory = feat ? [feat.contentVelocity[0], feat.contentVelocity[1], feat.contentDisplacement, feat.curvature] : item.vector;
    }
    items.push(item);
  }
  return items;
}

function retrievalPrediction(
  series: PreparedSeries,
  fitted: FittedModels,
  index: number,
  model: string,
  builder: (sample: number) => number[],
  mode: HSERMConfig['retrievalMode'],
  kernel: HSERMConfig['kernel'] = fitted.config.kernel,
): Prediction {
  const config = mergeHsermConfig({ ...fitted.config, kernel, rbfGamma: fitted.gamma });
  const retriever = new TrajectoryRetriever(config);
  retriever.setLibrary(libraryFor(series, fitted, index, builder, mode === 'trajectory'));
  const query = finiteRow(builder(index));
  const feat = trajectoryAt(series.points, series.states, index);
  const trajectory = feat ? [feat.contentVelocity[0], feat.contentVelocity[1], feat.contentDisplacement, feat.curvature] : query;
  return retriever.predict(query, index, model, mode, trajectory);
}

export function predictModel(
  series: PreparedSeries,
  fitted: FittedModels,
  index: number,
  model: ModelId,
): Prediction {
  const config = fitted.config;
  const estimator = new ProbabilityEstimator(config.minSimilarity, config.minSimilarityMass);
  const unexpected = unexpectedResponseAt(series.points, index, fitted.expected, config);

  if (model === 'M0') {
    return estimator.fromScores(fitted.prior, index, 'M0');
  }
  if (model === 'M1' || model === 'M2' || model === 'M3' || model === 'M4') {
    const row =
      model === 'M1'
        ? priceFeatures(series, index, config.lookback)
        : model === 'M2'
          ? deltaFeatures(series, index, config.lookback)
          : model === 'M3'
            ? currentFeatures(series, index)
            : sequentialFeatures(series, index, unexpected);
    const scores = predictSoftmax(fitted.softmax[model]!, finiteRow(row));
    return estimator.fromScores(scores, index, model);
  }
  if (model === 'M5') {
    return retrievalPrediction(
      series,
      fitted,
      index,
      'M5',
      (sample) => sequentialFeatures(series, sample, unexpectedResponseAt(series.points, sample, fitted.expected, config)),
      'knn',
    );
  }
  if (model === 'M6') {
    return retrievalPrediction(
      series,
      fitted,
      index,
      'M6',
      (sample) => sequentialFeatures(series, sample, unexpectedResponseAt(series.points, sample, fitted.expected, config)),
      'kernel',
      config.kernel,
    );
  }
  if (model === 'M7') {
    const state = series.states[index]!;
    const atr = series.points[index]!.atrKnown;
    const forecast = fitted.evolution.probabilities(state.vector, Number.isFinite(atr) ? atr : 1);
    const prediction = estimator.fromScores(
      [forecast.probabilities.down, forecast.probabilities.neutral, forecast.probabilities.up],
      index,
      'M7',
      forecast.expected,
    );
    prediction.expectedDisplacement = forecast.expected;
    return prediction;
  }
  if (model === 'M8') {
    return retrievalPrediction(
      series,
      fitted,
      index,
      'M8',
      (sample) => encodeSpatiotemporal(series.bars, series.points, sample, config).vector,
      'kernel',
      'rbf',
    );
  }

  const classical = retrievalPrediction(
    series,
    fitted,
    index,
    'M9',
    (sample) => {
      const state = series.states[sample]!;
      return complexEmbedding(state.efforts, state.responses);
    },
    'kernel',
    'rbf',
  );
  const amplitudes = amplitudesFromProbabilities(classical.probabilities);
  const restored = probabilitiesFromAmplitudes(amplitudes);
  return { ...classical, probabilities: restored, model: 'M9' };
}

export function expectedResponseValue(series: PreparedSeries, fitted: FittedModels, index: number): number {
  return expectedResponseAt(series.points, index, fitted.expected, fitted.config);
}

export { sequentialFeatures, unexpectedResponseAt, KernelSimilarity };
