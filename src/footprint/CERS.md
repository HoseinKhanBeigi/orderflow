# Candle Effort–Response Spine (CERS) v2

Deterministic mathematical structure for the internal distribution of aggressive effort and closing-position response on footprint price levels.

## Existing data used

| Source | Field | Use |
| --- | --- | --- |
| `FootprintBar.levels` | `price`, `buy`, `sell` | Local Ask/Bid → Volume, Delta, Effort |
| `FootprintBar` OHLC | `open`, `high`, `low`, `close` | Internal response and R proxy |
| Prior bar close | previous close | Structural response |
| `priorAtr` | prior completed ATR | Scale for local Response |

No neural nets, Hilbert spaces, retrieval, or quantum methods.

## Local fields

\[
\begin{aligned}
\mathrm{Volume} &= \mathrm{Ask}+\mathrm{Bid} \\
\mathrm{Delta} &= \mathrm{Ask}-\mathrm{Bid} \\
\mathrm{Effort} &= \frac{\mathrm{Delta}}{\mathrm{Volume}+\varepsilon} \\
\mathrm{Response} &= \frac{\mathrm{Close}-P}{\mathrm{ATR}_{t-1}+\varepsilon} \\
\mathrm{Agreement} &= \mathrm{Effort}\cdot\mathrm{Response} \\
\mathrm{WeightedAgreement} &= \mathrm{Volume}\cdot\mathrm{Agreement}
\end{aligned}
\]

`Response` is a **closing-position proxy**. It is not event-time impact and is not absorption proof.

## Candle summaries

\[
\begin{aligned}
\mathrm{Polarity} &= \frac{\sum \Delta}{\sum V} \\
\mathrm{SpineAgreement} &= \frac{\sum (V\cdot E\cdot R)}{\sum V} \\
\mathrm{EffortCenter} &= \frac{\sum (P\cdot|\Delta|)}{\sum |\Delta|} \\
\mathrm{SpineTension} &= \text{volume-weighted variance of } E \\
\mathrm{InternalResponse} &= \mathrm{Close}-\mathrm{Open} \\
\mathrm{StructuralResponse} &= \mathrm{Close}-\mathrm{PreviousClose}
\end{aligned}
\]

## Compact labels

| Label | Meaning | Thresholds (defaults) |
| --- | --- | --- |
| `EFFORT` | BUY / SELL / BALANCED from Polarity | \|Polarity\| ≥ 0.12 |
| `RESPONSE` | WITH / AGAINST / WEAK vs InternalResponse | same-sign product; weak if effort or move is small |
| `LOCATION` | UPPER / MIDDLE / LOWER from EffortCenter in observed span | ≤0.33 / mid / ≥0.67 |

## Visualization (v2)

Layout when CERS is on:

```text
BID VOLUME | EFFORT SPINE | ASK VOLUME
```

- Horizontal scale fixed at Effort ∈ [−1, +1] for every candle (no per-candle renormalization).
- Left = selling dominance, right = buying dominance.
- Yellow polyline connects observed nodes only (no invented levels).
- Node size ∝ executed volume.
- Node color: **cyan** agree, **orange** disagree, **gray** neutral (not bid/ask red-green).
- Blue marker = closing price across the spine lane only.
- Zero-effort axis drawn only inside the candle’s observed footprint range.
- Live candles are dashed / dimmed; completed spines are cached.

## Evolution

Consecutive spines keep absolute price coordinates and the same horizontal scale so migration and dominance shifts are visually comparable. Absolute drift vs relative shape distance remain separate metrics. No prediction signals in this phase.

## Assumptions and limitations

1. Aggressive buy/sell in footprint boxes are valid local effort.
2. Without timestamped trade paths, level Response is close-relative only.
3. Unvisited prices are omitted (not filled with fake zero-imbalance boxes).
4. Closing-position disagreement is descriptive, not confirmed absorption.
5. Prediction scoring is not included — construction and visualization only.
