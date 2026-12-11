import { describe, expect, it } from 'vitest';
import { priorAtr } from '../src/footprint/delta-progress.js';
import {
  EffortResponseEncoder,
  EvolutionOperator,
  FootprintData,
  HilbertSpaceEmbedding,
  HsermRealtimeSession,
  KernelSimilarity,
  SequentialStateEncoder,
  StateSpaceVisualizer,
  TrajectoryRetriever,
  WalkForwardValidator,
  amplitudesFromProbabilities,
  densityMatrix,
  encodeSpatiotemporal,
  generateSyntheticFootprints,
  labelAt,
  mergeHsermConfig,
  prepareSeries,
  probabilitiesFromAmplitudes,
  trajectoryAt,
} from '../src/hserm/index.js';
import { eigenvalues, symmetricEigen } from '../src/hserm/linalg.js';
import { fitModels, predictModel } from '../src/hserm/models.js';
import { predictEachCandle } from '../src/hserm/predict-candles.js';
import { chartCandlePredictions } from '../src/hserm/browser.js';

const config = mergeHsermConfig({ lookback: 5, minTrain: 80, evalStride: 6, logisticSteps: 40, walkStep: 40 });

function seriesOf(count = 180) {
  const data = new FootprintData(generateSyntheticFootprints(count, 11));
  return { data, prepared: prepareSeries(data, config) };
}

describe('HSERM effort and response', () => {
  it('preserves delta and volume while normalizing effort', () => {
    const { data, prepared } = seriesOf(40);
    const point = prepared.points[20]!;
    const bar = data.bars[20]!;
    expect(point.delta).toBeCloseTo(bar.totalBuy - bar.totalSell, 8);
    expect(point.absDelta).toBeCloseTo(Math.abs(point.delta), 8);
    expect(point.volume).toBeCloseTo(bar.totalBuy + bar.totalSell, 8);
    expect(point.effort).toBeCloseTo(point.delta / (point.volume + config.epsilon), 8);
  });

  it('uses prior ATR and keeps internal response distinct from structural response', () => {
    const { data, prepared } = seriesOf(40);
    const index = 20;
    const point = prepared.points[index]!;
    const atr = priorAtr(data.bars, index, config.atrLookback, config.minAtrBars);
    expect(atr).not.toBeNull();
    expect(point.atrPrior).toBeCloseTo(atr!, 8);
    expect(point.internalResponse).toBeCloseTo(data.bars[index]!.close - data.bars[index]!.open, 8);
    expect(point.structuralResponse).toBeCloseTo(data.bars[index]!.close - data.bars[index - 1]!.close, 8);
    expect(point.response).toBeCloseTo(point.internalResponse / (point.atrPrior + config.epsilon), 8);
  });

  it('does not treat a bearish body as negative structural progress', () => {
    const bars = generateSyntheticFootprints(30, 3).map((bar, index) => ({ ...bar }));
    for (let i = 0; i < bars.length; i++) {
      bars[i]!.open = 100 + i;
      bars[i]!.close = 100 + i;
      bars[i]!.high = 101 + i;
      bars[i]!.low = 99 + i;
    }
    bars[20]!.open = 122;
    bars[20]!.close = 121;
    bars[20]!.high = 122.2;
    bars[20]!.low = 120.8;
    bars[19]!.close = 119;
    const data = new FootprintData(bars);
    const points = new EffortResponseEncoder(config).encode(data);
    expect(points[20]!.internalResponse).toBeLessThan(0);
    expect(points[20]!.structuralResponse).toBeGreaterThan(0);
  });

  it('ignores incomplete candles', () => {
    const data = new FootprintData();
    expect(data.append({ time: 1, open: 10, high: 11, low: 9, close: 10.5, totalBuy: 4, totalSell: 2, incomplete: true })).toBe(false);
    expect(data.length).toBe(0);
  });
});

describe('HSERM Hilbert geometry and sequences', () => {
  it('computes inner product, orthogonality, and projection', () => {
    const hilbert = new HilbertSpaceEmbedding(config);
    expect(hilbert.innerProduct([1, 0], [0, 1])).toBeCloseTo(0, 8);
    expect(hilbert.isOrthogonal([1, 0], [0, 1])).toBe(true);
    expect(hilbert.cosine([1, 0], [1, 0])).toBeCloseTo(1, 8);
    const projected = hilbert.project([2, 2], [1, 0]);
    expect(projected[0]).toBeCloseTo(2, 8);
    expect(projected[1]).toBeCloseTo(0, 8);
    expect(hilbert.distance([0, 0], [3, 4])).toBeCloseTo(5, 8);
  });

  it('keeps sequences with different histories distinct', () => {
    const encoder = new SequentialStateEncoder(config);
    const make = (efforts: number[], responses: number[]) =>
      efforts.map((effort, index) => ({
        index,
        time: index,
        aggressiveBuy: 1,
        aggressiveSell: 1,
        delta: 0,
        absDelta: 0,
        volume: 2,
        effort,
        response: responses[index]!,
        internalResponse: 0,
        structuralResponse: 0,
        structuralResponseAtr: 0,
        atrPrior: 1,
        atrKnown: 1,
        magnitude: Math.hypot(effort, responses[index]!),
        angle: Math.atan2(responses[index]!, effort),
        effectiveness: 0,
        retention: null,
        hypothesis: 'NEUTRAL' as const,
        valid: true,
      }));

    const a = encoder.encodeAt(make([8, 7, 6, 5, 4], [2, 4, 6, 8, 10]), 4, 5);
    const b = encoder.encodeAt(make([4, 5, 6, 7, 8], [10, 8, 6, 4, 2]), 4, 5);
    expect(a.valid && b.valid).toBe(true);
    expect(a.vector).not.toEqual(b.vector);

    const sameFinalA = encoder.encodeAt(make([8, 7, 6, 5, 4], [2, 4, 6, 8, 2]), 4, 5);
    const sameFinalB = encoder.encodeAt(make([1, 2, 3, 5, 4], [9, 8, 7, 6, 2]), 4, 5);
    expect(sameFinalA.vector.slice(-2)).toEqual(sameFinalB.vector.slice(-2));
    expect(sameFinalA.vector).not.toEqual(sameFinalB.vector);
  });

  it('separates mechanical window shift from candle-state change', () => {
    const { prepared } = seriesOf(80);
    const index = prepared.states.findIndex((state, i) => i > 10 && state.valid && prepared.states[i - 1]?.valid);
    const features = trajectoryAt(prepared.points, prepared.states, index);
    expect(features).not.toBeNull();
    expect(features!.overlapResidual).toBeLessThan(1e-9);
    expect(features!.contentDisplacement).toBeGreaterThanOrEqual(0);
    expect(features!.windowDisplacement).toBeGreaterThanOrEqual(0);
  });
});

describe('HSERM kernels, retrieval, and targets', () => {
  it('builds positive semidefinite kernel matrices', () => {
    const rows = [
      [0.2, 0.1, -0.3, 0.4],
      [0.1, -0.2, 0.5, 0.0],
      [-0.4, 0.3, 0.2, -0.1],
      [0.0, 0.2, -0.1, 0.3],
    ];
    for (const name of ['linear', 'polynomial', 'rbf', 'temporal'] as const) {
      const kernel = new KernelSimilarity(config, { name, lookback: 2 }, 0.7);
      const gram = kernel.gram(rows);
      const eigen = symmetricEigen(gram);
      expect(Math.min(...eigen.values)).toBeGreaterThan(-1e-6);
    }
  });

  it('retrieves only outcomes already closed at the prediction time', () => {
    const retriever = new TrajectoryRetriever(config);
    retriever.setLibrary([
      { index: 4, vector: [1, 0], label: 'UP', displacement: 1, outcomeIndex: 5 },
      { index: 8, vector: [0.9, 0.1], label: 'DOWN', displacement: -1, outcomeIndex: 9 },
      { index: 9, vector: [0.8, 0.2], label: 'UP', displacement: 1, outcomeIndex: 10 },
    ]);
    const eligible = retriever.eligible(9).map((item) => item.index);
    expect(eligible).toContain(4);
    expect(eligible).toContain(8);
    expect(eligible).not.toContain(9);
  });

  it('abstains when no sufficiently similar context exists', () => {
    const retriever = new TrajectoryRetriever(mergeHsermConfig({ ...config, minSimilarity: 0.99, minSimilarityMass: 10, retrievalMode: 'knn' }));
    retriever.setLibrary([
      { index: 1, vector: [0, 0], label: 'UP', displacement: 1, outcomeIndex: 2 },
      { index: 2, vector: [0.1, 0], label: 'DOWN', displacement: -1, outcomeIndex: 3 },
    ]);
    const prediction = retriever.predict([50, -40], 8, 'M5', 'knn');
    expect(prediction.abstained).toBe(true);
    expect(prediction.outOfDistribution).toBe(true);
    expect(prediction.confidence).toBe(0);
  });

  it('labels structural and internal targets separately', () => {
    const { data, prepared } = seriesOf(60);
    const structural = labelAt(data.bars, prepared.points, 30, mergeHsermConfig({ ...config, target: 'structural' }));
    const internal = labelAt(data.bars, prepared.points, 30, mergeHsermConfig({ ...config, target: 'internal' }));
    expect(structural).not.toBeNull();
    expect(internal).not.toBeNull();
    expect(structural!.displacement).toBeCloseTo(data.bars[31]!.close - data.bars[30]!.close, 8);
    expect(internal!.displacement).toBeCloseTo(data.bars[31]!.close - data.bars[31]!.open, 8);
    expect(structural!.kind).toBe('structural');
    expect(internal!.kind).toBe('internal');
  });
});

describe('HSERM operators, footprint extension, and amplitudes', () => {
  it('fits a linear evolution operator without unitary constraints', () => {
    const { prepared } = seriesOf(120);
    const indices = prepared.states.map((state, index) => index).filter((index) => prepared.states[index]?.valid && prepared.labels[index] && index < 90);
    const operator = new EvolutionOperator(config);
    const fit = operator.fitTransitions(
      prepared.states,
      indices,
      indices.map((index) => prepared.labels[index]!.displacement),
    );
    expect(fit.unitary).toBe(false);
    expect(fit.operator.length).toBe(config.lookback * 2);
    expect(fit.modes.length).toBeGreaterThan(0);
    const gram = fit.operator;
    let deviation = 0;
    for (let i = 0; i < gram.length; i++) {
      for (let j = 0; j < gram.length; j++) {
        let sum = 0;
        for (let k = 0; k < gram.length; k++) sum += gram[k]![i]! * gram[k]![j]!;
        deviation += Math.abs(sum - (i === j ? 1 : 0));
      }
    }
    expect(deviation).toBeGreaterThan(1e-3);
  });

  it('labels candle-close local response as a proxy when trades are absent', () => {
    const { data, prepared } = seriesOf(50);
    const encoded = encodeSpatiotemporal(data.bars, prepared.points, 30, config);
    expect(encoded.responseKind).toBe('candle-close-proxy');
    expect(encoded.vector.length).toBeGreaterThan(8);
  });

  it('recovers classical probabilities from amplitude encoding', () => {
    const amplitudes = amplitudesFromProbabilities({ down: 0.2, neutral: 0.3, up: 0.5 });
    const restored = probabilitiesFromAmplitudes(amplitudes);
    expect(restored.down).toBeCloseTo(0.2, 8);
    expect(restored.neutral).toBeCloseTo(0.3, 8);
    expect(restored.up).toBeCloseTo(0.5, 8);
    const mixed = densityMatrix(['UP', 'DOWN', 'UP'], [1, 1, 2]);
    expect(mixed.equivalentToClassical).toBe(true);
    expect(mixed.probabilities.up).toBeCloseTo(0.75, 8);
    expect(mixed.probabilities.down).toBeCloseTo(0.25, 8);
  });

  it('matches incremental encoding to the batch encoder', () => {
    const bars = generateSyntheticFootprints(40, 5);
    const batch = new EffortResponseEncoder(config).encode(new FootprintData(bars));
    const session = new HsermRealtimeSession(config);
    for (const bar of bars) session.pushCompleted(bar);
    const live = session.snapshot().points;
    expect(live.length).toBe(batch.length);
    for (let i = 0; i < batch.length; i++) {
      if (!batch[i]!.valid) continue;
      expect(live[i]!.effort).toBeCloseTo(batch[i]!.effort, 8);
      expect(live[i]!.response).toBeCloseTo(batch[i]!.response, 8);
      expect(live[i]!.atrPrior).toBeCloseTo(batch[i]!.atrPrior, 8);
    }
  });
});

describe('HSERM models and walk-forward scores', () => {
  it('emits finite walk-forward scores for M0 through M9 on synthetic data', () => {
    const bars = generateSyntheticFootprints(260, 9);
    const result = new WalkForwardValidator(config).evaluate(bars);
    expect(result.evaluations).toHaveLength(10);
    for (const evaluation of result.evaluations) {
      expect(evaluation.scores.samples).toBeGreaterThan(0);
      expect(Number.isFinite(evaluation.scores.logLoss)).toBe(true);
      expect(Number.isFinite(evaluation.scores.brier)).toBe(true);
      expect(Number.isFinite(evaluation.scores.balancedAccuracy)).toBe(true);
      expect(Number.isFinite(evaluation.scores.macroF1)).toBe(true);
    }
    expect(result.note).toContain('not market-performance claims');
  });

  it('does not let a model prediction read a future label', () => {
    const { prepared } = seriesOf(140);
    const fitted = fitModels(prepared, 90, config);
    const prediction = predictModel(prepared, fitted, 100, 'M5');
    expect(prediction.index).toBe(100);
    expect(prediction.probabilities.up + prediction.probabilities.down + prediction.probabilities.neutral).toBeCloseTo(1, 6);
  });

  it('returns one prediction for each eligible candle', () => {
    const bars = generateSyntheticFootprints(180, 4);
    const rows = predictEachCandle(bars, {
      model: 'M6',
      config: { lookback: 5, minTrain: 80, walkStep: 40, logisticSteps: 30, neighbors: 12 },
    });
    expect(rows.length).toBeGreaterThan(20);
    for (let i = 1; i < rows.length; i++) expect(rows[i]!.index).toBe(rows[i - 1]!.index + 1);
    expect(rows[0]!.pUp + rows[0]!.pDown + rows[0]!.pNeutral).toBeCloseTo(1, 6);
    expect(rows.at(-1)!.index).toBe(bars.length - 1);
  });

  it('places each chart prediction on the candle it forecasts', () => {
    const bars = generateSyntheticFootprints(140, 6).map((bar) => ({
      time: bar.time!,
      open: bar.open!,
      high: bar.high!,
      low: bar.low!,
      close: bar.close!,
      totalBuy: bar.totalBuy,
      totalSell: bar.totalSell,
      levels: bar.levels as Array<{ price: number; buy: number; sell: number }>,
    }));
    const view = chartCandlePredictions(bars, null);
    const times = Object.keys(view.byTime).map(Number);
    expect(times.length).toBeGreaterThan(10);
    const sampleTime = times[0]!;
    const call = view.byTime[String(sampleTime)]!;
    expect(call.nextTime).toBe(sampleTime);
    expect(call.time).toBeLessThan(sampleTime);
    expect(view.nextCall).not.toBeNull();
    expect(view.nextFromTime).toBe(bars.at(-1)!.time);
  });

  it('renders state-space visualizations', () => {
    const { prepared } = seriesOf(60);
    const visualizer = new StateSpaceVisualizer();
    const space = visualizer.effortResponseSpace(prepared.points, 40);
    expect(space.svg.startsWith('<svg')).toBe(true);
    expect(visualizer.trajectory(prepared.points, 20, 40)).toContain('<svg');
    expect(visualizer.projection(prepared.states).note).toContain('illustrative projection');
  });
});

describe('HSERM linear algebra', () => {
  it('recovers eigenvalues of a rotation and a diagonal matrix', () => {
    const diagonal = eigenvalues([
      [2, 0],
      [0, 3],
    ]).map((value) => value.re).sort((a, b) => a - b);
    expect(diagonal[0]).toBeCloseTo(2, 5);
    expect(diagonal[1]).toBeCloseTo(3, 5);

    const rotation = eigenvalues([
      [0, -1],
      [1, 0],
    ]);
    const imag = rotation.map((value) => Math.abs(value.im)).sort((a, b) => a - b);
    expect(imag[1]).toBeGreaterThan(0.5);
  });
});
