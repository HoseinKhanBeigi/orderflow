import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { candlePredictionsCsv, predictEachCandle } from '../src/hserm/predict-candles.js';
import { generateSyntheticFootprints } from '../src/hserm/synthetic.js';
import type { HsermBarInput } from '../src/hserm/types.js';
import type { ModelId } from '../src/hserm/models.js';

const file = process.argv[2];
const model = (process.argv[3] as ModelId | undefined) ?? 'M6';

function loadBars(): HsermBarInput[] {
  if (!file) return generateSyntheticFootprints(520, 7);
  const payload = JSON.parse(readFileSync(file, 'utf8')) as HsermBarInput[] | { bars: HsermBarInput[] };
  return Array.isArray(payload) ? payload : payload.bars;
}

const rows = predictEachCandle(loadBars(), {
  model,
  config: { lookback: 5, minTrain: 120, walkStep: 50, logisticSteps: 80, neighbors: 15, maxHistory: 400 },
});

mkdirSync('research/hserm/outputs', { recursive: true });
writeFileSync('research/hserm/outputs/candle-predictions.json', JSON.stringify(rows, null, 2));
writeFileSync('research/hserm/outputs/candle-predictions.csv', candlePredictionsCsv(rows));
console.log(`Wrote ${rows.length} candle predictions to research/hserm/outputs/candle-predictions.csv`);
for (const row of rows.slice(0, 8)) {
  console.log(
    `candle ${row.index} t=${row.time} -> next ${row.nextIndex}: ${row.predicted}  P(up)=${row.pUp.toFixed(3)} P(down)=${row.pDown.toFixed(3)} P(neutral)=${row.pNeutral.toFixed(3)} actual=${row.actual ?? 'pending'}`,
  );
}
