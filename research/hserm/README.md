# Hilbert Space Effort–Response Model

JavaScript/TypeScript implementation for the order-flow engine.

The mathematical formulation, assumptions, limitations, architecture, and experimental plan are in [FORMULATION.md](./FORMULATION.md).

## Use

```ts
import { FootprintData, WalkForwardValidator, generateSyntheticFootprints } from '../../src/hserm/index.js';

const data = new FootprintData(generateSyntheticFootprints());
const result = new WalkForwardValidator().evaluate(data);
```

Footprint bars from the engine can be passed directly, including `totalBuy`, `totalSell`, and `levels`.

## Tests

```bash
npx vitest run tests/hserm.test.ts
```

## Experiment

```bash
npx tsx scripts/hserm-experiment.ts
```

The experiment runner evaluates the synthetic generator only. It does not report market performance. A historical footprint sample is required before any market conclusion.

Completed candles can be pushed one at a time through `HsermRealtimeSession`. Incomplete candles are ignored.
