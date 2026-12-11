import { mkdirSync, writeFileSync } from 'node:fs';
import { runSyntheticExperiment } from '../src/hserm/experiment.js';

const report = runSyntheticExperiment({ bars: 520, seed: 7, lookback: 5 });
mkdirSync('research/hserm/outputs', { recursive: true });
writeFileSync('research/hserm/outputs/synthetic-report.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
