import type { FootprintBar, FootprintLevel } from '../footprint/types.js';

export type NextCandleClass = 'DOWN' | 'NEUTRAL' | 'UP';

export type TargetKind = 'structural' | 'internal';

export type EffortResponseHypothesis =
  | 'EFFECTIVE_BUYING'
  | 'EFFECTIVE_SELLING'
  | 'INEFFECTIVE_BUYING'
  | 'INEFFECTIVE_SELLING'
  | 'STRONG_EFFORT_WEAK_RESPONSE'
  | 'WEAK_EFFORT_STRONG_RESPONSE'
  | 'OPPOSITE_DIRECTION'
  | 'NEUTRAL';

export interface HsermLevel {
  price: number;
  buy: number;
  sell: number;
}

export interface HsermTrade {
  timestamp: number;
  price: number;
  quoteValue: number;
  side: 'BUY' | 'SELL' | string;
}

/** Completed-candle input. Accepts engine footprint bars and compact wire bars. */
export interface HsermBarInput {
  time?: number;
  t?: number;
  open?: number;
  o?: number;
  high?: number;
  h?: number;
  low?: number;
  l?: number;
  close?: number;
  c?: number;
  totalBuy?: number;
  tb?: number;
  totalSell?: number;
  ts?: number;
  aggressiveBuy?: number;
  aggressiveSell?: number;
  levels?: Array<HsermLevel | FootprintLevel | [number, number, number]>;
  lv?: Array<[number, number, number]>;
  trades?: HsermTrade[];
  incomplete?: boolean;
  symbol?: string;
}

export interface HsermBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  totalBuy: number;
  totalSell: number;
  levels: HsermLevel[];
  trades: HsermTrade[];
  symbol: string;
}

export interface EffortResponsePoint {
  index: number;
  time: number;
  aggressiveBuy: number;
  aggressiveSell: number;
  delta: number;
  absDelta: number;
  volume: number;
  effort: number;
  response: number;
  internalResponse: number;
  structuralResponse: number;
  structuralResponseAtr: number;
  atrPrior: number;
  atrKnown: number;
  magnitude: number;
  angle: number;
  effectiveness: number;
  retention: number | null;
  hypothesis: EffortResponseHypothesis;
  valid: boolean;
}

export interface SequentialState {
  index: number;
  lookback: number;
  /** Ordered [E, R] pairs. Length 2N. */
  vector: number[];
  /** Ordered [log1p(|D|), log1p(V), structural ATR] per candle. */
  magnitude: number[];
  efforts: number[];
  responses: number[];
  valid: boolean;
}

export interface TrajectoryFeatures {
  index: number;
  windowVelocity: number[];
  windowAcceleration: number[];
  windowDisplacement: number;
  contentVelocity: [number, number];
  contentDisplacement: number;
  overlapResidual: number;
  orientationChange: number;
  curvature: number;
  persistence: number;
  candlePersistence: number;
  centroidDistance: number;
  convergence: number;
  regimeChanged: boolean;
}

export interface ClassProbabilities {
  down: number;
  neutral: number;
  up: number;
}

export interface Prediction {
  index: number;
  probabilities: ClassProbabilities;
  predicted: NextCandleClass;
  expectedDisplacement: number;
  uncertainty: number;
  confidence: number;
  abstained: boolean;
  outOfDistribution: boolean;
  model: string;
}

export interface LabeledOutcome {
  index: number;
  label: NextCandleClass;
  displacement: number;
  atr: number;
  kind: TargetKind;
}

export interface NeighborHit {
  index: number;
  similarity: number;
  distance: number;
  label: NextCandleClass;
  displacement: number;
}

export type { FootprintBar };
