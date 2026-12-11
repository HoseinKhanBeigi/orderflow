import type { HSERMConfig } from './config.js';
import { DEFAULT_HSERM_CONFIG } from './config.js';
import { HilbertSpaceEmbedding } from './hilbert.js';
import { norm, wrapAngle } from './linalg.js';
import type { EffortResponsePoint, SequentialState, TrajectoryFeatures } from './types.js';

export class SequentialStateEncoder {
  private readonly hilbert: HilbertSpaceEmbedding;

  constructor(private readonly config: HSERMConfig = DEFAULT_HSERM_CONFIG) {
    this.hilbert = new HilbertSpaceEmbedding(config);
  }

  encode(series: EffortResponsePoint[], lookback = this.config.lookback): SequentialState[] {
    return series.map((_, index) => this.encodeAt(series, index, lookback));
  }

  encodeAt(series: EffortResponsePoint[], index: number, lookback = this.config.lookback): SequentialState {
    const start = index - lookback + 1;
    const vector: number[] = [];
    const magnitude: number[] = [];
    const efforts: number[] = [];
    const responses: number[] = [];
    let valid = start >= 0;
    for (let i = Math.max(0, start); i <= index; i++) {
      const point = series[i];
      if (!point?.valid) valid = false;
    }
    if (start < 0 || !valid) {
      return { index, lookback, vector: [], magnitude: [], efforts: [], responses: [], valid: false };
    }
    for (let i = start; i <= index; i++) {
      const point = series[i]!;
      vector.push(point.effort, point.response);
      magnitude.push(Math.log1p(point.absDelta), Math.log1p(point.volume), Number.isFinite(point.structuralResponseAtr) ? point.structuralResponseAtr : 0);
      efforts.push(point.effort);
      responses.push(point.response);
    }
    return { index, lookback, vector, magnitude, efforts, responses, valid: vector.length === lookback * 2 };
  }

  /** Retrieval vector: ordered effort–response, optional magnitude, current geometry. */
  retrievalVector(
    state: SequentialState,
    point: EffortResponsePoint,
    unexpected: number,
    previousEffectiveness: number,
  ): number[] {
    const out = state.vector.slice();
    if (this.config.includeMagnitude) out.push(...state.magnitude);
    out.push(
      Number.isFinite(unexpected) ? unexpected : 0,
      Number.isFinite(point.effectiveness) ? point.effectiveness : 0,
      Number.isFinite(previousEffectiveness) ? point.effectiveness - previousEffectiveness : 0,
      Number.isFinite(point.structuralResponseAtr) ? point.structuralResponseAtr : 0,
      Number.isFinite(point.magnitude) ? point.magnitude : 0,
      Number.isFinite(point.angle) ? point.angle : 0,
    );
    return out;
  }
}

function candleVelocity(series: EffortResponsePoint[], index: number): [number, number] {
  const current = series[index];
  const previous = series[index - 1];
  if (!current?.valid || !previous?.valid) return [0, 0];
  return [current.effort - previous.effort, current.response - previous.response];
}

function angleBetween(a: [number, number], b: [number, number]): number {
  const na = Math.hypot(a[0], a[1]);
  const nb = Math.hypot(b[0], b[1]);
  if (na < 1e-12 || nb < 1e-12) return 0;
  const cos = Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1]) / (na * nb)));
  return Math.acos(cos);
}

/**
 * Window velocity includes the mechanical shift of a rolling observation window.
 * Content velocity is the change of the candle state itself.
 * overlapResidual aligns shared candles and should be ~0 for a correct window.
 */
export function trajectoryAt(
  series: EffortResponsePoint[],
  states: SequentialState[],
  index: number,
  hilbert = new HilbertSpaceEmbedding(),
): TrajectoryFeatures | null {
  const current = states[index];
  const previous = states[index - 1];
  const older = states[index - 2];
  if (!current?.valid || !previous?.valid) return null;

  const windowVelocity = current.vector.map((value, i) => value - (previous.vector[i] ?? 0));
  const prevVelocity = older?.valid
    ? previous.vector.map((value, i) => value - (older.vector[i] ?? 0))
    : windowVelocity.map(() => 0);
  const windowAcceleration = windowVelocity.map((value, i) => value - (prevVelocity[i] ?? 0));

  const shared = current.lookback - 1;
  let overlap = 0;
  for (let k = 0; k < shared; k++) {
    const prevE = previous.vector[(k + 1) * 2] ?? 0;
    const prevR = previous.vector[(k + 1) * 2 + 1] ?? 0;
    const curE = current.vector[k * 2] ?? 0;
    const curR = current.vector[k * 2 + 1] ?? 0;
    overlap += (prevE - curE) ** 2 + (prevR - curR) ** 2;
  }

  const contentVelocity = candleVelocity(series, index);
  const prevContent = candleVelocity(series, index - 1);
  const curvature = angleBetween(prevContent, contentVelocity);

  const centroid = current.vector.map(() => 0);
  let count = 0;
  for (let i = Math.max(0, index - current.lookback); i < index; i++) {
    const state = states[i];
    if (!state?.valid) continue;
    for (let j = 0; j < centroid.length; j++) centroid[j]! += state.vector[j] ?? 0;
    count += 1;
  }
  if (count) for (let j = 0; j < centroid.length; j++) centroid[j]! /= count;
  const centroidDistance = count ? hilbert.distance(current.vector, centroid) : 0;
  const prevCentroidDistance =
    previous.valid && count ? hilbert.distance(previous.vector, centroid) : centroidDistance;

  const point = series[index]!;
  const prevPoint = series[index - 1]!;
  return {
    index,
    windowVelocity,
    windowAcceleration,
    windowDisplacement: norm(windowVelocity),
    contentVelocity,
    contentDisplacement: Math.hypot(contentVelocity[0], contentVelocity[1]),
    overlapResidual: Math.sqrt(overlap),
    orientationChange: wrapAngle((point.angle || 0) - (prevPoint.angle || 0)),
    curvature,
    persistence: hilbert.cosine(current.vector, previous.vector),
    candlePersistence: hilbert.cosine([point.effort, point.response], [prevPoint.effort, prevPoint.response]),
    centroidDistance,
    convergence: prevCentroidDistance - centroidDistance,
    regimeChanged: point.hypothesis !== prevPoint.hypothesis,
  };
}

export function trajectories(
  series: EffortResponsePoint[],
  states: SequentialState[],
): Array<TrajectoryFeatures | null> {
  return states.map((_, index) => trajectoryAt(series, states, index));
}

/** Contexts with the same final pair remain distinct when history differs. */
export function contextsDiffer(a: SequentialState, b: SequentialState, tol = 1e-9): boolean {
  if (a.vector.length !== b.vector.length) return true;
  return a.vector.some((value, i) => Math.abs(value - (b.vector[i] ?? 0)) > tol);
}
