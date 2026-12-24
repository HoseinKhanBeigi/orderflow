# Market context: spatial concentration, territory retention, sequential confirmation

Code: `src/footprint/market-context.ts` (browser build `public/market-context.js`).
Tests: `tests/market-context.test.ts`.
Chart: the **Ctx** toggle shows three labels under each candle. Hover a label for the numbers.

Everything here is descriptive. It produces no probability, prediction or trade instruction.

## Inputs reused (not recomputed)

| Quantity | Source |
| --- | --- |
| Per box A, B, V, D, E, L, H, close position, BUY/SELL_DISAGREEMENT, Strength | `classifyDisagreementBoxes` / `analyzeDisagreementCandle` (`disagreement.ts`) |
| Candle Δ, BD ratio, SD ratio, disagreement balance DB, total disagreement | `analyzeDisagreementCandle` |
| Prior ATR | `priorAtr` (`delta-progress.ts`): mean true range of the prior 14 candles, needs 5, never includes the current candle |

Box price P(i) is the box midpoint. The footprint stores no traded-price average per box, so the error is at most half a box.

## Module 1: spatial concentration

```
VolumeCenter = Σ P·V / Σ V        BuyCenter  = Σ P·A / Σ A
SellCenter   = Σ P·B / Σ B        EffortCenter = Σ P·|D| / Σ |D|
CloseVsX     = (Close − X) / PriorATR
BuySellSeparation = (BuyCenter − SellCenter) / PriorATR
XMigration(t) = X(t) − X(t−1)     (and / PriorATR)
```

- A centre is `null` when its weights sum to 0. Every ATR-normalized value is `null` when ATR is missing (0 never occurs, because `priorAtr` returns `null` for 0).
- **Distribution:** ABOVE_CLOSE is L > C, BELOW_CLOSE is H < C, INSIDE_CLOSE is L ≤ C ≤ H. Each share is divided by that side's own total. INSIDE_CLOSE is kept as its own category. Raw volume is never labelled disagreement; that stays with the BD/SD classes.
- **Dominant boxes:** POC, max A, max B, max |D|, strongest BUY_ and SELL_DISAGREEMENT (by Strength). Each records where the close sits relative to that box. Ties are reported as `tieCount` and broken toward the box nearest the close, then toward the higher price.
- **Volume migration direction:** STABLE when |migration| ≤ 0.05 × ATR.

## Module 2: territory retention

```
Retention(t)   = (Close(t) − Origin) / (Destination − Origin)     (never clipped)
Retracement    = 1 − Retention
RetentionChange = Retention(t) − Retention(t−1), same reference only
Direction       = sign(Destination − Origin)
Opposing(t)     = max(0, −Direction · Δ(t))
Supporting(t)   = max(0,  Direction · Δ(t))
```

- **Method A, `PREVIOUS`:** the previous completed candle. The reference changes every candle, so RetentionChange is `null`.
- **Method B, `EXPANSION`:** the latest completed candle with |close − open| ≥ 1.0 × its own prior ATR. A candle becomes the reference only after it closes, so it is never its own reference. The reference stays fixed until a newer expansion closes. Cumulative efforts, the lowest retention, "origin erased" (any close with retention ≤ 0) and failed erase attempts (NORMAL or HIGH opposing effort while retention stays above 0) all accumulate on that one reference.
- A move smaller than max(0.1 × ATR, `minDisplacementAbs`) is ignored.
- **Effort level:** the percentile of the opposing effort against |Δ| of up to 50 earlier completed candles (at least 10 needed). HIGH is ≥ p70 and LOW is ≤ p30 (or exactly 0).
- **Structure:** internal response (close − open), structural response (close − previous close), body centre and its migration, HH / HL / LH / LL.
  - A **breach** means price traded beyond the previous boundary.
  - **Acceptance** means the candle closed beyond it.
  - A **failed break** is a breach that closed back inside, i.e. wick penetration only.

## Module 3: sequential confirmation

Each completed candle carries the context vector defined in the spec (19 features). Windows are 3, 5 and 10 completed candles. For every feature and window the code records:

- the valid count
- the 1st and 2nd differences
- the mean and the sample standard deviation
- the least-squares slope
- the rising and falling runs of differences
- directional persistence
- sign reversals

### Patterns: exact conditions (window of N completed candles)

The default slope thresholds are ε = 0.02 per candle for ratios and ε_A = 0.02 ATR per candle for price features. pMin = 0.6, retainMin = 0.5 and tol = 0.1 ATR.

| | Conditions (MATCH / CONTRA) | Per-candle condition (persistence) |
| --- | --- | --- |
| **A** Increasing buying disagreement | share of Δ>0 ≥ pMin / share of Δ<0 ≥ pMin · slope(BD) > ε / < −ε · slope(ΔClose/ATR) < −ε_A / > ε_A · close − BuyCenter ≤ tol, or its slope < −ε_A / last > tol and slope ≥ 0 | Δ>0, BD ≥ 0.15, CloseVsBuy ≤ tol |
| **B** Increasing selling disagreement | mirror of A with SD and SellCenter | Δ<0, SD ≥ 0.15, CloseVsSell ≥ −tol |
| **C** Bullish territory retention | expansion reference bullish / bearish · slope(opposing / median prior \|Δ\|) on the same reference > ε / < −ε · retention ≥ retainMin / below it · origin never erased / erased | bullish reference, opposing > 0, retention ≥ retainMin |
| **D** Bearish territory retention | mirror of C | mirror of C |
| **E** Increasing bullish effectiveness | slope(ΔClose/ATR) > ε_A / < −ε_A · slope(positive Δ / scale) ≤ ε / > ε · slope(VolumeCenter/ATR) > ε_A / < −ε_A · bullish retention ≥ retainMin / ≤ 0 (NA without a bullish reference) | ΔClose > 0 and VolumeMigration > 0 |
| **F** Increasing bearish effectiveness | mirror of E | mirror of E |
| **G** Structural failure | slope(\|Δ\| / scale) > ε / < −ε · tests of the window high or low (within 0.15 ATR) ≥ max(2, ⌈0.3N⌉) · no close accepted beyond the prior window extreme / the latest close accepted · slope(total disagreement) > ε / < −ε | wick-only break of the previous high or low |
| **H** Context transition | split the window into a first and a second half; prior direction d = sign Σ(ΔClose/ATR) in the first half · d-signed progress fell by more than ε_A / rose by more than ε_A · mean DB changes sign / keeps it · mean body migration changes sign / keeps it · mean VolumeMigration in the second half opposite to d / with d | body migration flips sign |

A condition that cannot be evaluated is NA. A value between the MATCH and CONTRA thresholds is NEUTRAL.

### States (deterministic)

| State | Rule |
| --- | --- |
| INSUFFICIENT_DATA | fewer than N valid candles (ATR known and volume > 0), or fewer than 3 evaluable conditions |
| REVERSING | CONTRA outnumbers MATCH and the previous candle's state was active (EMERGING, PERSISTENT or STRENGTHENING) |
| CONFLICTING | at least one CONTRA, and MATCH covers at least half of the evaluable conditions |
| ISOLATED | every evaluable condition matches, but at most 1 candle meets the per-candle condition |
| STRENGTHENING | full match, persistence ≥ pMin, and persistence·N + run rose from an active previous state |
| PERSISTENT | full match, persistence ≥ pMin |
| EMERGING | full match, persistence < pMin |
| WEAKENING | not a full match, CONTRA not in the majority, previous state active |
| NONE | none of the above |

C and D read NONE (or REVERSING when they were previously active) once the expansion reference points the other way.

Three consecutive matches score higher than three scattered ones, because the run is part of the STRENGTHENING score and is reported separately.

**Overall context:** CONFLICTING when a bullish pattern (C or E) and a bearish one (D or F) are active together. Otherwise it is the headline pattern's state, where the headline is the highest-ranked pattern that is not itself conflicting. If there is no such pattern, it is NONE.

## Chart labels (Ctx: On)

```
VC▲ +0.4        volume-centre migration (▲ ▼ =) · (Close − VolumeCenter) / ATR
▼RET 70% H      reference direction · territory retained · opposing effort (L / N / H)
BULL HOLD PERS  headline pattern + state on the 5-candle window  ("CTX —" = none, "CTX LIVE" = forming)
```

Hovering shows the Layer-3 panel (VOLUME MIGRATION, TERRITORY RETAINED, OPPOSING EFFORT, DISAGREEMENT, PERSISTENCE, CONTEXT), all spatial values, both territory references, the structure, and the headline pattern's conditions on every window.

Thresholds can be overridden through localStorage `fpCtxConfig`, for example `{"expansionBodyAtr":1.5}`. Box thresholds follow the **Dis** preset.

## Repaint and leakage

`MarketContextTracker` computes a completed candle once, from that candle and earlier ones, and then returns the same object on every later update. A completed candle is rebuilt only when its own inputs change (a data correction). In that case every later completed candle is rebuilt in order. Older history loaded later does not rewrite candles that are already frozen. The forming candle is provisional, uses the live price, and has no sequence.

## Limitations

- P(i) is the box midpoint, not the traded-price average.
- On 5m and higher timeframes without Postgres history, closed candles come from the kline backfill. Their levels are a proxy spread of taker buy/sell, not a real footprint, so spatial values there are approximate.
- Method A retention changes are undefined by construction (the reference moves every candle).
- The patterns are research definitions with configurable thresholds. They have not been tuned or validated against outcomes.
