import { classIndex } from './targets.js';
import type { ClassProbabilities, NextCandleClass, Prediction } from './types.js';

export interface ScoreReport {
  balancedAccuracy: number;
  macroF1: number;
  logLoss: number;
  brier: number;
  calibrationError: number;
  stability: number;
  flipRate: number;
  samples: number;
  abstentionRate: number;
}

function probOf(p: ClassProbabilities, label: NextCandleClass): number {
  if (label === 'DOWN') return p.down;
  if (label === 'NEUTRAL') return p.neutral;
  return p.up;
}

export function scorePredictions(predictions: Prediction[], labels: NextCandleClass[]): ScoreReport {
  const n = Math.min(predictions.length, labels.length);
  if (!n) {
    return {
      balancedAccuracy: 0,
      macroF1: 0,
      logLoss: 0,
      brier: 0,
      calibrationError: 0,
      stability: 0,
      flipRate: 0,
      samples: 0,
      abstentionRate: 0,
    };
  }

  const classes: NextCandleClass[] = ['DOWN', 'NEUTRAL', 'UP'];
  const recalls: number[] = [];
  const f1s: number[] = [];
  for (const label of classes) {
    let tp = 0;
    let fn = 0;
    let fp = 0;
    let support = 0;
    for (let i = 0; i < n; i++) {
      const actual = labels[i]!;
      const predicted = predictions[i]!.predicted;
      if (actual === label) support += 1;
      if (actual === label && predicted === label) tp += 1;
      if (actual === label && predicted !== label) fn += 1;
      if (actual !== label && predicted === label) fp += 1;
    }
    if (support > 0) recalls.push(tp / support);
    const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
    f1s.push(precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0);
  }

  let logLoss = 0;
  let brier = 0;
  let abstained = 0;
  for (let i = 0; i < n; i++) {
    const prediction = predictions[i]!;
    const label = labels[i]!;
    const p = Math.min(1 - 1e-12, Math.max(1e-12, probOf(prediction.probabilities, label)));
    logLoss -= Math.log(p);
    for (const cls of classes) {
      const target = cls === label ? 1 : 0;
      const value = probOf(prediction.probabilities, cls);
      brier += (value - target) ** 2;
    }
    if (prediction.abstained) abstained += 1;
  }

  const bins = 10;
  const binCount = Array<number>(bins).fill(0);
  const binAcc = Array<number>(bins).fill(0);
  const binConf = Array<number>(bins).fill(0);
  for (let i = 0; i < n; i++) {
    const prediction = predictions[i]!;
    const confidence = Math.max(prediction.probabilities.down, prediction.probabilities.neutral, prediction.probabilities.up);
    const bin = Math.min(bins - 1, Math.floor(confidence * bins));
    binCount[bin]! += 1;
    binConf[bin]! += confidence;
    if (prediction.predicted === labels[i]) binAcc[bin]! += 1;
  }
  let calibrationError = 0;
  for (let b = 0; b < bins; b++) {
    if (!binCount[b]) continue;
    calibrationError += (binCount[b]! / n) * Math.abs(binAcc[b]! / binCount[b]! - binConf[b]! / binCount[b]!);
  }

  let stability = 0;
  let flips = 0;
  let steps = 0;
  for (let i = 1; i < n; i++) {
    stability += Math.abs(predictions[i]!.probabilities.up - predictions[i - 1]!.probabilities.up);
    if (predictions[i]!.predicted !== predictions[i - 1]!.predicted) flips += 1;
    steps += 1;
  }

  return {
    balancedAccuracy: recalls.length ? recalls.reduce((s, v) => s + v, 0) / recalls.length : 0,
    macroF1: f1s.reduce((s, v) => s + v, 0) / f1s.length,
    logLoss: logLoss / n,
    brier: brier / n,
    calibrationError,
    stability: steps ? stability / steps : 0,
    flipRate: steps ? flips / steps : 0,
    samples: n,
    abstentionRate: abstained / n,
  };
}

function erfc(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const erf =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) *
      Math.exp(-ax * ax);
  return 1 - sign * erf;
}

export function mcNemar(
  left: Prediction[],
  right: Prediction[],
  labels: NextCandleClass[],
): { statistic: number; pValue: number; leftOnly: number; rightOnly: number } {
  let leftOnly = 0;
  let rightOnly = 0;
  const n = Math.min(left.length, right.length, labels.length);
  for (let i = 0; i < n; i++) {
    const a = left[i]!.predicted === labels[i];
    const b = right[i]!.predicted === labels[i];
    if (a && !b) leftOnly += 1;
    if (!a && b) rightOnly += 1;
  }
  const denom = leftOnly + rightOnly;
  const statistic = denom === 0 ? 0 : (Math.abs(leftOnly - rightOnly) - 1) ** 2 / denom;
  const pValue = denom === 0 ? 1 : erfc(Math.sqrt(statistic / 2));
  return { statistic, pValue, leftOnly, rightOnly };
}

export function oneHotIndex(label: NextCandleClass): number {
  return classIndex(label);
}
