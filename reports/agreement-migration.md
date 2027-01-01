# Agreement migration and price following

Code: `src/footprint/agreement-migration.ts` (engine), `src/footprint/agreement-validation.ts` (§9 statistics), `scripts/agreement-validation.ts` (real-data run), chart layers in `public/app.js` (header menu **Agree**, layers A–E).
Results: `reports/agreement-validation.md` (generated from data; see that file for the numbers).

It uses deterministic arithmetic only: no training, no fitted model, no extra indicators, no order execution.

## 1. Box states

For each footprint box with range [L, H], delta D = ask − bid and candle close C:

| State | Rule |
|---|---|
| BA buy agreement | D > 0 and C > H |
| SA sell agreement | D < 0 and C < L |
| BD buy disagreement | D > 0 and C < L |
| SD sell disagreement | D < 0 and C > H |
| UB unresolved buying | D > 0 and L ≤ C ≤ H |
| US unresolved selling | D < 0 and L ≤ C ≤ H |
| BAL balanced | D = 0 |

Boxes come from the existing `classifyDisagreementBoxes` (same boxes, same boundaries). Empty, negative or non-finite boxes are dropped and counted in `skippedBoxes`. On the chart the engine runs on the **display bucket**, so each state refers to a box you can hover.

## 2–3. Strength, ratios, balances, centres

- Strength(S) = Σ |D| over boxes in state S. TotalEffort = Σ |D| over all valid boxes (not total volume, not |candle Δ|).
- Ratio(S) = Strength(S) / TotalEffort; null when TotalEffort = 0.
- AgreementBalance = (BA − SA) / TotalEffort. DisagreementBalance = (SD − BD) / TotalEffort. UnresolvedBalance = (UB − US) / TotalEffort.
- Centre(S) = Σ price·|D| / Σ |D| over boxes in S. **null** when S is absent (never 0).

## 4. Migration

- Raw(S) = Centre_t(S) − Centre_{t−1}(S); Ticks = Raw / tick; ATR-normalised = Raw / ATR(t−1).
- A state counts as present when Ratio(S) ≥ `presenceMin` (0.05).
- Kind: UP / DOWN when |Ticks| > `stationaryTicks` (1), else STATIONARY; EMERGING (absent → present), DISAPPEARING (present → absent), ABSENT. No migration is computed across a missing state.
- Direction change: UP ↔ DOWN against the state's last non-stationary move.
- Windows 3 / 5 / 10 (primary 5): velocity = mean ticks per candle; acceleration = last − previous migration; centre slope = least-squares slope in ticks per candle; persistence = share of defined migrations that have the sign of their sum; direction = UP / DOWN / FLAT from the slope against `slopeEpsTicks` (0.5); strength slope = slope of Ratio(S).

## 5. Box transitions

- A current box is matched to every previous-candle box it overlaps by actual price: overlap = |[L,H] ∩ [L',H']| / min(height, height') ≥ `overlapMin` (0.5). Row index is never used, so different grids and aggregation still match.
- Each match records the zone, previous and current state, both deltas, overlap, effort change |D| − |D'|, close change, the consecutive count (candles the zone held its state) and `samePrice` (identical box boundaries).
- Meaningful = one of SD→BA, BD→SA, BA→BA, SA→SA, BA→BD, SA→SD, BD→BD, SD→SD and |D| ≥ `transitionMinEffortShare` (0.1) × TotalEffort. The chart shows SD→BA, BD→SA, BA→BD and SA→SD.
- Boxes with no overlapping previous box go to `newTerritory`.

## 6. Unresolved memory

- Every UB / US box at a completed candle's close becomes pending and keeps its original state.
- Later closes are checked in order; **the first close outside the box resolves it**: UB above → DELAYED_BA, UB below → DELAYED_BD, US below → DELAYED_SA, US above → DELAYED_SD. A close inside leaves it pending. After `unresolvedExpiry` (10) candles it is EXPIRED.
- Each resolution records its origin time, resolving candle time and elapsed candles. The pending record is never edited.
- Running stats: created, resolved, expired, pending, resolution rate = resolved / (resolved + expired), average candles to resolve, delayed agreement effort (BA + SA), delayed disagreement effort (BD + SD), pending effort, and counts per outcome.

## 7. Patterns A–G

Each pattern is evaluated on windows 3 / 5 / 10 that end at the latest completed candle. Every condition is MATCH / CONTRA / NEUTRAL / NA. The pattern state (ISOLATED, EMERGING, PERSISTENT, STRENGTHENING, WEAKENING, REVERSING, CONFLICTING, INSUFFICIENT_DATA, NONE) comes from the existing `classifyContextState` in `market-context.ts`, using the condition counts and the per-candle match persistence. A pattern is confirmed at the close of the candle that completes it, never earlier.

| Pattern | Conditions |
|---|---|
| A bullish continuation | BA centre slope > +0.5 ticks/candle; BA ratio mean ≥ 0.05 and its slope ≥ −0.02; slope of Close/ATR > +0.02; mean BD ratio ≤ 0.2; delayed resolutions of unresolved buying inside the window mostly DELAYED_BA |
| B bearish continuation | mirror with SA, SD, lower closes and DELAYED_SA |
| C bullish reversal candidate | SD centre in the lower half of the window's range; later BA overlapping that SD zone (or an SD→BA transition); downward progress (close-to-close / ATR) weakening between the window's halves; last close above the SD candle's close |
| D bearish reversal candidate | mirror with BD in the upper half, SA, upward progress, lower close |
| E buying weakness | BA migration in the second half ≤ half of the first half (first half up); BD ratio slope > +0.02; mean candle Δ > 0; last close is not the window's highest close |
| F selling weakness | mirror with SA, SD, Δ < 0, lowest close |
| G uncertain | mean (UB + US) ratio ≥ 0.4; agreement balance changes sign ≥ 2 times; close-to-close directional persistence < 0.6; fewer than half the candles have BA or SA present |

Per-candle match used for persistence: A = BA UP and higher close; B = SA DOWN and lower close; C = an SD→BA transition; D = a BD→SA transition; E = BD ratio rises and Δ > 0; F = SD ratio rises and Δ < 0; G = UB + US ≥ 0.4.

## 8. Market state machine (primary window)

Rules are checked in this order:

1. **INSUFFICIENT_DATA**: every pattern is INSUFFICIENT_DATA.
2. **CONFLICTING**: a bullish pattern (A or C) and a bearish pattern (B or D) are both active (EMERGING / PERSISTENT / STRENGTHENING).
3. Bullish active: **BULLISH_WEAKENING** if E is active; else **BULLISH_CONTINUATION** if A is PERSISTENT / STRENGTHENING; else **BULLISH_EMERGING**.
4. Bearish active: the mirror, with F and B.
5. Previous state bullish, no bullish pattern active, and E active or A WEAKENING → **BULLISH_WEAKENING** (bearish mirror).
6. Otherwise **UNRESOLVED**.

Each result carries current and previous state, duration in completed candles, the supporting and contradicting patterns, and the reason text (for example `BULLISH_CONTINUATION → BULLISH_WEAKENING: …`).

## Non-repainting and leakage

- `AgreementTracker` freezes each completed candle (keyed by time plus an OHLC / volume fingerprint) and returns the same object on later updates. If a completed bar's data changes (a correction), that candle and every later one are rebuilt in order.
- The forming candle is provisional. It gets states, centres, migration and transitions only: no unresolved memory, no patterns, no market state.
- ATR(t−1) uses only candles before t. Validation events use only candles up to t, and an event whose outcome falls outside its own segment is dropped. Tests check that appending or changing future candles leaves earlier rows byte-identical.

## §9 validation method

See `reports/agreement-validation.md`. FutureResponse(t, h) = (Close(t+h) − Close(t)) / ATR(t−1) for h = 1, 2, 3, 5. The split is chronological: the first 60% is in-sample, the last 40% out-of-sample. The signals are BA up, SA down, SD→BA, BD→SA, delayed BA / SA, migration with limited disagreement, migration with a recent delayed resolution, and the market state. The baselines are unconditional, price momentum, candle delta sign, agreement balance alone, migration alone (for the combined signals), and a matched price-only baseline (recent-return × volatility terciles fitted in-sample). The Wilson and mean intervals use n_eff, the number of events at least h candles apart, so overlapping outcomes are not counted as independent.

## Chart layers (header → Agree)

| Layer | Shows |
|---|---|
| A | Green BA and red SA centre lines through the candle column. A missing state breaks the line. Hover a dot for strength, ratio and migration |
| B | Orange BD diamond on the ask edge and cyan SD diamond on the bid edge at their centres. Size follows the ratio |
| C | Dashed gray zones from each UB / US box until its resolution or expiry. The lower-right corner shows →BA / →BD / →SA / →SD / ✕ (expired) / … (pending) |
| D | SD→BA, BD→SA, BA→BD and SA→SD tags on the row's lower-left corner, away from the centred numbers. Meaningful transitions only |
| E | Top-left panel for the last completed candle: BA migration, SA migration, agreement balance, disagreement balance, unresolved effort, persistence, market state. Hover for patterns and unresolved stats |

All layers start off. Each one is switched on by itself, and the choice is saved in `localStorage.fpAgreeLayers`. Thresholds can be overridden with JSON in `localStorage.fpAgreeConfig`.

## Assumptions

- The box grid is the footprint grid the caller supplies. On the chart this is the display bucket, so results change with zoom (a coarser bucket gives more UB / US). The validation script uses a fixed grid (BTC: 50 USD = 5 ticks).
- Aggressor side comes from Binance's maker flag. Delta is quote volume (USD).
- The threshold defaults are round starting values. They were **not fitted** to any data, in-sample or out-of-sample.

## Limitations

- The validation covers one symbol, one timeframe and one box size over about 30 days. Rare events (transitions, delayed resolutions) have small n and wide intervals.
- No costs, slippage or execution are modelled. This measures price following, not a strategy.
- Results depend on box size: the same market read on a 20 USD grid and a 320 USD grid gives different states.
- Pattern conditions are literal translations of the spec's wording into arithmetic. Other reasonable translations exist.
