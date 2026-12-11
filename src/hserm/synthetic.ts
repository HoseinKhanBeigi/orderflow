import { mulberry32, normalSample } from './linalg.js';
import type { HsermBarInput, HsermLevel } from './types.js';

/**
 * Deterministic synthetic footprint series with regime structure.
 * Used for software checks and geometry tests. Not market evidence.
 */
export function generateSyntheticFootprints(count = 640, seed = 7): HsermBarInput[] {
  const rng = mulberry32(seed);
  const bars: HsermBarInput[] = [];
  let price = 100;
  for (let i = 0; i < count; i++) {
    const regime = Math.floor(i / 80) % 4;
    const open = price;
    let buy = 40 + rng() * 20;
    let sell = 40 + rng() * 20;
    let move = normalSample(rng) * 0.15;

    if (regime === 0) {
      buy = 90 + rng() * 30;
      sell = 30 + rng() * 15;
      move = 0.35 + rng() * 0.25;
    } else if (regime === 1) {
      buy = 110 + rng() * 25;
      sell = 35 + rng() * 10;
      move = normalSample(rng) * 0.04;
    } else if (regime === 2) {
      buy = 28 + rng() * 12;
      sell = 95 + rng() * 25;
      move = -(0.3 + rng() * 0.25);
    } else {
      buy = 25 + rng() * 10;
      sell = 25 + rng() * 10;
      move = normalSample(rng) * 0.45;
    }

    const close = Math.max(1, open + move);
    const high = Math.max(open, close) + rng() * 0.08;
    const low = Math.min(open, close) - rng() * 0.08;
    price = close;

    const levels: HsermLevel[] = [];
    const center = Math.round(close * 100) / 100;
    for (let offset = -4; offset <= 4; offset++) {
      const share = Math.max(0.05, 1 - Math.abs(offset) * 0.15);
      levels.push({
        price: Number((center + offset * 0.01).toFixed(6)),
        buy: buy * share * (0.08 + rng() * 0.04),
        sell: sell * share * (0.08 + rng() * 0.04),
      });
    }

    bars.push({
      time: 1_700_000_000 + i * 60,
      open,
      high,
      low,
      close,
      totalBuy: buy,
      totalSell: sell,
      levels,
      symbol: 'SYNTH',
    });
  }
  return bars;
}
