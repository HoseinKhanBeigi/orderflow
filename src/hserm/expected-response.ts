import type { HSERMConfig } from './config.js';
import { DEFAULT_HSERM_CONFIG } from './config.js';
import { ridgeFit, ridgePredict } from './linalg.js';
import type { EffortResponsePoint } from './types.js';

export interface ExpectedResponseModel {
  beta: number[];
  fitted: boolean;
}

function contextFeatures(series: EffortResponsePoint[], index: number, lookback: number): number[] | null {
  const point = series[index];
  if (!point?.valid) return null;
  const from = Math.max(0, index - lookback);
  let sumE = 0;
  let sumR = 0;
  let sumS = 0;
  let n = 0;
  for (let i = from; i < index; i++) {
    const prev = series[i];
    if (!prev?.valid) continue;
    sumE += prev.effort;
    sumR += prev.response;
    sumS += Number.isFinite(prev.structuralResponseAtr) ? prev.structuralResponseAtr : 0;
    n += 1;
  }
  const meanE = n ? sumE / n : 0;
  const meanR = n ? sumR / n : 0;
  const meanS = n ? sumS / n : 0;
  return [1, point.effort, Math.abs(point.effort), Math.log1p(point.volume), meanE, meanR, meanS];
}

/**
 * Expected response fit exclusively on the supplied training indices.
 * Context averages use candles strictly before the observation.
 */
export function fitExpectedResponse(
  series: EffortResponsePoint[],
  trainIndices: number[],
  config: HSERMConfig = DEFAULT_HSERM_CONFIG,
): ExpectedResponseModel {
  const rows: number[][] = [];
  const y: number[] = [];
  for (const index of trainIndices) {
    const features = contextFeatures(series, index, config.lookback);
    const response = series[index]?.response;
    if (!features || response == null || !Number.isFinite(response)) continue;
    rows.push(features);
    y.push(response);
  }
  if (rows.length < 8) return { beta: [0, 0, 0, 0, 0, 0, 0], fitted: false };
  return { beta: ridgeFit(rows, y, config.expectedResponseLambda, false), fitted: true };
}

export function expectedResponseAt(
  series: EffortResponsePoint[],
  index: number,
  model: ExpectedResponseModel,
  config: HSERMConfig = DEFAULT_HSERM_CONFIG,
): number {
  if (!model.fitted) return 0;
  const features = contextFeatures(series, index, config.lookback);
  if (!features) return 0;
  return ridgePredict(model.beta, features);
}

export function unexpectedResponseAt(
  series: EffortResponsePoint[],
  index: number,
  model: ExpectedResponseModel,
  config: HSERMConfig = DEFAULT_HSERM_CONFIG,
): number {
  const response = series[index]?.response;
  if (response == null || !Number.isFinite(response)) return 0;
  return response - expectedResponseAt(series, index, model, config);
}
