import type { HSERMConfig } from './config.js';
import { DEFAULT_HSERM_CONFIG, mergeHsermConfig } from './config.js';
import { FootprintData } from './footprint-data.js';
import { fitModels, predictModel, prepareSeries, type ModelId } from './models.js';
import type { HsermBarInput, NextCandleClass, Prediction } from './types.js';

export interface CandlePrediction {
  /** Candle index whose close is the prediction time. */
  index: number;
  time: number;
  /** Prediction is for the candle after `index`. */
  nextIndex: number;
  nextTime: number | null;
  model: string;
  predicted: NextCandleClass;
  pDown: number;
  pNeutral: number;
  pUp: number;
  expectedDisplacement: number;
  uncertainty: number;
  confidence: number;
  abstained: boolean;
  actual: NextCandleClass | null;
  actualDisplacement: number | null;
  correct: boolean | null;
}

function rowFrom(
  prediction: Prediction,
  series: ReturnType<typeof prepareSeries>,
  index: number,
): CandlePrediction {
  const label = series.labels[index];
  const next = series.bars[index + 1];
  return {
    index,
    time: series.bars[index]!.time,
    nextIndex: index + 1,
    nextTime: next?.time ?? null,
    model: prediction.model,
    predicted: prediction.predicted,
    pDown: prediction.probabilities.down,
    pNeutral: prediction.probabilities.neutral,
    pUp: prediction.probabilities.up,
    expectedDisplacement: prediction.expectedDisplacement,
    uncertainty: prediction.uncertainty,
    confidence: prediction.confidence,
    abstained: prediction.abstained,
    actual: label?.label ?? null,
    actualDisplacement: label?.displacement ?? null,
    correct: label ? prediction.predicted === label.label : null,
  };
}

/**
 * One next-candle prediction for every completed candle that has a valid state.
 * The call at candle t uses only information available at that close.
 */
export function predictEachCandle(
  input: FootprintData | HsermBarInput[],
  options: { model?: ModelId; config?: Partial<HSERMConfig> } = {},
): CandlePrediction[] {
  const config = mergeHsermConfig({
    ...DEFAULT_HSERM_CONFIG,
    evalStride: 1,
    ...options.config,
  });
  const model = options.model ?? 'M6';
  const series = prepareSeries(input, config);
  const out: CandlePrediction[] = [];
  if (series.bars.length <= config.minTrain) return out;

  let fitted = fitModels(series, config.minTrain, config);
  let lastFit = config.minTrain;

  for (let index = config.minTrain; index < series.bars.length; index++) {
    if (!series.states[index]?.valid) continue;
    if (index - lastFit >= config.walkStep) {
      fitted = fitModels(series, index, config);
      lastFit = index;
    }
    out.push(rowFrom(predictModel(series, fitted, index, model), series, index));
  }
  return out;
}

export function candlePredictionsCsv(rows: CandlePrediction[]): string {
  const header = [
    'index',
    'time',
    'nextIndex',
    'nextTime',
    'model',
    'predicted',
    'pDown',
    'pNeutral',
    'pUp',
    'expectedDisplacement',
    'uncertainty',
    'confidence',
    'abstained',
    'actual',
    'actualDisplacement',
    'correct',
  ];
  const lines = [header.join(',')];
  for (const row of rows) {
    lines.push(
      [
        row.index,
        row.time,
        row.nextIndex,
        row.nextTime ?? '',
        row.model,
        row.predicted,
        row.pDown,
        row.pNeutral,
        row.pUp,
        row.expectedDisplacement,
        row.uncertainty,
        row.confidence,
        row.abstained,
        row.actual ?? '',
        row.actualDisplacement ?? '',
        row.correct ?? '',
      ].join(','),
    );
  }
  return lines.join('\n');
}
