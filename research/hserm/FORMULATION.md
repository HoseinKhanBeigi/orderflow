# Hilbert Space Effort–Response Model (HSERM)

Mathematical formulation, assumptions, limitations, architecture, and experimental plan.

This document is the research specification for the TypeScript implementation in `src/hserm`. Markets are **not** treated as quantum systems. Hilbert-space language is used as a rigorous geometric framework for effort–response states, trajectories, kernels, and operators.

---

## 1. Research objective

**Hypothesis.** The evolution of the relationship between aggressive effort and observed price response contains information about the market state and its subsequent evolution.

The object of study is the conditional distribution of the next completed candle given the effort–response history available at the close of candle \(t\):

\[
P\bigl(Y(t+1)\mid \Psi(t)\bigr).
\]

The scientific question is whether Hilbert-space geometry and dynamics add measurable predictive information beyond conventional sequential effort–response features. Performance claims require out-of-sample measurement. Unmeasured claims are not results.

---

## 2. Observations

For each completed candle \(t\), using aggressive buy and sell volume already recorded by the footprint engine (`totalBuy`, `totalSell`):

\[
\begin{aligned}
A(t) &= \text{aggressive buying volume},\\
B(t) &= \text{aggressive selling volume},\\
D(t) &= A(t) - B(t),\\
V(t) &= A(t) + B(t),\\
E(t) &= \frac{D(t)}{V(t)+\varepsilon},\\
R(t) &= \frac{\mathrm{Close}(t)-\mathrm{Open}(t)}{\mathrm{ATR}(t-1)+\varepsilon}.
\end{aligned}
\]

\(\mathrm{ATR}(t-1)\) is the mean true range of prior completed candles only, matching `priorAtr` in `src/footprint/delta-progress.ts`: true range uses the previous close, the current candle is excluded, and the value is undefined until the warm-up length is met.

Normalized effort \(E(t)\in[-1,1]\) discards magnitude. The encoder therefore preserves

\[
|D(t)|,\qquad V(t),\qquad D(t).
\]

Internal and structural response are distinct:

\[
\begin{aligned}
\mathrm{InternalResponse}(t) &= \mathrm{Close}(t)-\mathrm{Open}(t),\\
\mathrm{StructuralResponse}(t) &= \mathrm{Close}(t)-\mathrm{Close}(t-1).
\end{aligned}
\]

A bearish candle (\(\mathrm{Close}<\mathrm{Open}\)) can still have positive structural progress, for example after a gap above the previous close. Direction of the body is not identified with structural progress.

Structural response is also stored in ATR units:

\[
R^{\mathrm{struct}}(t)=\frac{\mathrm{StructuralResponse}(t)}{\mathrm{ATR}(t-1)+\varepsilon}.
\]

---

## 3. Candle state in a real Hilbert space

The elementary state is

\[
\psi(t)=\bigl(E(t),R(t)\bigr)\in \mathbb{R}^{2}.
\]

The ambient space is the real Hilbert space \(\mathcal{H}_{2}=\mathbb{R}^{2}\) with weighted inner product

\[
\langle u,v\rangle_{W}=u^{\top}Wv,\qquad W=W^{\top}\succ 0.
\]

The default is \(W=I\). A diagonal weight can emphasize response relative to effort without changing the topology.

| Quantity | Definition | Geometric reading |
| --- | --- | --- |
| Magnitude | \(\lVert\psi\rVert_{W}\) | Joint intensity of normalized effort and ATR response |
| Direction | \(\theta=\mathrm{atan2}(R,E)\) | Orientation of response relative to effort |
| Inner product | \(\langle\psi,\varphi\rangle_{W}\) | Alignment of two effort–response configurations |
| Cosine | \(\langle\psi,\varphi\rangle/(\lVert\psi\rVert\lVert\varphi\rVert)\) | Orientation agreement, scale-free |
| Distance | \(\lVert\psi-\varphi\rVert_{W}\) | Dissimilarity of configurations |
| Orthogonality | \(\langle\psi,\varphi\rangle_{W}\approx 0\) | Configurations with no linear alignment |
| Projection | \(\mathrm{proj}_{\varphi}\psi=\frac{\langle\psi,\varphi\rangle}{\langle\varphi,\varphi\rangle}\varphi\) | Component of the current state along a reference state |
| Orientation change | \(\mathrm{wrap}(\theta(t)-\theta(t-1))\) | Rotation of the effort–response relationship |

These readings are descriptive. Labels below are **hypotheses about liquidity conditions**, not observations of hidden resting liquidity:

| Hypothesis | Geometric condition |
| --- | --- |
| Effective buying | \(E>\tau_{E}\) and \(R>\tau_{R}\) |
| Effective selling | \(E<-\tau_{E}\) and \(R<-\tau_{R}\) |
| Ineffective buying | \(E>\tau_{E}\) and response weak or non-positive |
| Ineffective selling | \(E<-\tau_{E}\) and response weak or non-negative |
| Strong effort, weak response | \(\lvert E\rvert\) high relative to a causal baseline, \(\lvert R\rvert\) low |
| Weak effort, strong response | \(\lvert E\rvert\) low, \(\lvert R\rvert\) high |
| Opposite-direction response | \(E\cdot R<0\) with \(\lvert E\rvert\) above the flat-effort threshold |

Thresholds are estimated from past candles only, or set as explicit configuration. They are not fitted on the evaluation window.

---

## 4. Sequential state

A single candle does not identify the market context. The sequential state of lookback \(N\) is the ordered concatenation

\[
\Psi(t)=\bigl(
E(t-N+1),R(t-N+1),\ldots,E(t),R(t)
\bigr)\in\mathbb{R}^{2N}.
\]

\(\mathbb{R}^{2N}\) with \(\langle x,y\rangle=x^{\top}y\) (or a temporally weighted inner product) is a finite-dimensional Hilbert space. Temporal order is part of the coordinate system: coordinate \(2k\) is the effort of the \(k\)-th candle in the window, not a bag of observations.

Windows studied: \(N\in\{3,5,10,20,50\}\).

Two sequences can share a final observation and still be different states. With the example contexts

\[
\begin{aligned}
A&: E=(8,7,6,5,4),\quad R=(2,4,6,8,10),\\
B&: E=(4,5,6,7,8),\quad R=(10,8,6,4,2),
\end{aligned}
\]

the final pairs differ in this illustration, and even if the final pair were identical the preceding coordinates would differ. Context A is rising response with falling effort (increasing responsiveness). Context B is falling response with rising effort (decreasing responsiveness). Any representation that collapses the window to its last point, or to an order-invariant summary, identifies these contexts incorrectly.

Auxiliary coordinates preserve magnitude:

\[
Z(t)=\bigl(\log(1+|D|),\log(1+V),R^{\mathrm{struct}}\bigr)
\]

for each candle in the window, concatenated after \(\Psi(t)\) when magnitude-aware retrieval is enabled.

---

## 5. Trajectories and geometric dynamics

The market is represented as a discrete trajectory

\[
\Psi(t-3)\to\Psi(t-2)\to\Psi(t-1)\to\Psi(t).
\]

\[
\begin{aligned}
\mathrm{StateVelocity}(t)&=\Psi(t)-\Psi(t-1),\\
\mathrm{StateAcceleration}(t)&=\mathrm{StateVelocity}(t)-\mathrm{StateVelocity}(t-1).
\end{aligned}
\]

Derived quantities:

- direction of movement: unit velocity when the displacement exceeds a numerical floor;
- displacement magnitude: \(\lVert\mathrm{StateVelocity}(t)\rVert\);
- orientation change of the trajectory: angle between successive velocities;
- curvature: turning angle of candle-state velocities, and Menger curvature of three successive candle states;
- persistence: cosine similarity of consecutive states, plus candle-level cosine \(\cos(\psi(t),\psi(t-1))\);
- convergence / divergence: change in distance from the current state to the causal centroid of recent states;
- regime transition: change in the effort–response hypothesis label, or a large candle-state rotation.

### Mechanical window shift versus genuine change

\(\Psi(t)\) and \(\Psi(t-1)\) share \(N-1\) candles, stored at shifted coordinates. Window velocity therefore mixes three effects:

1. deletion of the oldest candle,
2. insertion of the newest candle,
3. reindexing of the shared candles.

A pure coordinate shift of an unchanged window is not evidence of a change in effort–response dynamics. The implementation separates:

- **window displacement**, \(\lVert\Psi(t)-\Psi(t-1)\rVert\), which includes the mechanical shift;
- **content displacement**, \(\lVert\psi(t)-\psi(t-1)\rVert\), the change in the candle state itself;
- **aligned overlap residual**, the difference between the shared candles of \(\Psi(t-1)\) and the corresponding prefix of \(\Psi(t)\) after coordinate alignment. For a correctly constructed rolling window this residual is numerically zero; a nonzero residual indicates a construction error rather than market motion.

Lead–lag analysis compares trajectory features at \(t\) with subsequent price direction. Any association is reported only from chronological evaluation, not from in-sample inspection alone.

---

## 6. Effort–response geometry and expected response

\[
\begin{aligned}
\mathrm{Magnitude}(t)&=\sqrt{E(t)^{2}+R(t)^{2}},\\
\mathrm{Angle}(t)&=\mathrm{atan2}(R(t),E(t)).
\end{aligned}
\]

Changes \(\Delta\mathrm{Magnitude}\) and wrapped \(\Delta\mathrm{Angle}\) describe changes in the orientation and intensity of aggression effectiveness. They do not by themselves identify the cause.

Effectiveness is measured without dividing by near-zero delta:

\[
\mathrm{Effectiveness}(t)=\mathrm{sign}_{\tau}(E(t))\cdot R(t),
\]

where \(\mathrm{sign}_{\tau}(E)=0\) when \(\lvert E\rvert\) is below the flat-effort threshold. A bounded companion is \(\tanh(R(t))\cdot\mathrm{sign}_{\tau}(E(t))\).

Expected response is a function of contemporaneous effort, volume, and causal context:

\[
\widehat{R}(t)=f\bigl(E(t),V(t),\mathrm{Context}(t)\bigr),
\]

\[
\mathrm{UnexpectedResponse}(t)=R(t)-\widehat{R}(t).
\]

The baseline \(f\) is ridge regression on

\[
\bigl(1,\,E,\,\lvert E\rvert,\,\log(1+V),\,\overline{E}_{\mathrm{past}},\,\overline{R}_{\mathrm{past}},\,\overline{R}^{\mathrm{struct}}_{\mathrm{past}}\bigr).
\]

Context averages use candles strictly before \(t\). Coefficients are fit on the training fold only and then applied forward.

Interpretive distinctions, again as hypotheses:

- increasing effectiveness: effectiveness above its recent causal median while effort and response agree;
- decreasing effectiveness: effectiveness below that median;
- unexpected price sensitivity: large positive unexpected response in the direction of effort;
- potential absorption: strong effort, weak response, and unexpected response against the effort direction;
- directional disagreement: \(E\cdot R<0\);
- structural progress: \(R^{\mathrm{struct}}\);
- retention: structural progress relative to internal response, with a floor on the denominator so a flat body does not explode the ratio.

---

## 7. Reproducing kernel Hilbert space

A feature map \(\Phi:X\to\mathcal{H}\) into an RKHS defines

\[
K(x_{i},x_{j})=\langle\Phi(x_{i}),\Phi(x_{j})\rangle_{\mathcal{H}}.
\]

Kernels used when an RKHS interpretation is required are positive semidefinite:

| Kernel | Formula | PSD condition enforced |
| --- | --- | --- |
| Linear | \(x_{i}\cdot x_{j}\) | always |
| Polynomial | \((\gamma x_{i}\cdot x_{j}+c)^{d}\) | \(c\ge 0\), \(d\in\mathbb{N}\), \(\gamma>0\) |
| Gaussian RBF | \(\exp(-\gamma\lVert x_{i}-x_{j}\rVert^{2})\) | \(\gamma>0\) |
| Temporally weighted linear | \(\sum_{k}w_{k}\langle x_{i}^{(k)},x_{j}^{(k)}\rangle\) | \(w_{k}>0\) |
| Temporally weighted RBF | \(\exp(-\gamma\sum_{k}w_{k}\lVert x_{i}^{(k)}-x_{j}^{(k)}\rVert^{2})\) | equivalent to RBF on diagonally scaled coordinates |

Recent candles receive larger weights \(w_{k}=\exp(-\lambda(N-1-k))\), while the full sequence remains in the kernel argument. Order is preserved because weights are indexed by position.

Nonlinear separation is evaluated by comparing kernel models with linear models on the same chronological splits. A richer embedding is useful only if it improves out-of-sample probability scores, not because the feature space is higher dimensional.

RBF bandwidth uses the median heuristic on **training** pairwise distances only:

\[
\gamma=\frac{1}{2\,\mathrm{median}\{\lVert x_{i}-x_{j}\rVert^{2}:i<j\}}.
\]

---

## 8. Historical trajectory retrieval

Retrieval uses effort–response context, not price similarity. The similarity inputs are:

- effort sequence,
- response sequence,
- changes in effectiveness,
- unexpected response,
- geometric state evolution,
- structural response.

Price level itself is not a retrieval key.

For a query at the close of candle \(t\), a historical state \(s\) is eligible only when its outcome candle \(s+1\) has already closed, hence \(s\le t-1\). Examples whose outcomes were not yet observable are excluded.

Similarity weights are nonnegative. Cosine similarity is mapped by \(\max(0,\mathrm{cosine})\). RBF values are already nonnegative.

\[
P(\mathrm{Up}\mid\Psi)=\frac{\sum_{i}s_{i}\,\mathbf{1}[Y_{i}=\mathrm{Up}]}{\sum_{i}s_{i}}.
\]

The same construction yields bearish and neutral probabilities.

If the total similarity mass is below a configured floor, or the nearest similarity is below a minimum, the query is marked out of distribution. The estimator then returns the training class prior with low confidence and does **not** emit a confident directional call.

Methods:

- nearest-neighbor retrieval,
- kernel-weighted forecasting,
- trajectory matching on recent candle-state displacements,
- conditional outcome distributions,
- retrieval confidence from neighbor agreement and similarity mass,
- out-of-distribution detection from maximum similarity and distance to the training support.

---

## 9. Market evolution operators

A linear transition model is

\[
\Psi(t+1)\approx U\Psi(t).
\]

The regularized estimator on training transitions is ridge regression:

\[
U=YX^{\top}(XX^{\top}+\lambda I)^{-1}.
\]

\(U\) is **not** constrained to be unitary. Markets are open, stochastic, and nonstationary; probability mass is not conserved by the state coordinates, and there is no physical requirement that \(U^{\top}U=I\).

Further estimators:

- Dynamic Mode Decomposition on sequential-state snapshots;
- EDMD with a polynomial dictionary, a finite-dimensional Koopman approximation;
- kernel EDMD / kernel Koopman with an RBF kernel, still a linear operator on the lifted or kernel coordinates;
- a nonlinear transition baseline given by the kernel-weighted retrieval model, which does not assume a single linear map.

Spectral diagnostics of the learned operator:

- \(\lvert\lambda\rvert\approx 1\): persistent modes;
- \(\lvert\lambda\rvert<1\): decaying modes;
- complex conjugate pairs: oscillatory modes;
- \(\lvert\lambda\rvert>1\): expanding modes, interpreted as local linear instability rather than as a trading signal.

Eigenvectors and DMD modes are descriptive summaries of the fitted linearization on the training window. They are not invariant market laws.

The newest response coordinate of the predicted next sequential state is used as a forecast of the next internal response. A separate ridge map predicts structural displacement. Uncertainty is the training residual scale.

---

## 10. Quantum-inspired representation

Classical baselines are established first.

Binary outcomes may be written

\[
\lvert\psi_{\mathrm{market}}\rangle=\alpha\lvert\mathrm{Up}\rangle+\beta\lvert\mathrm{Down}\rangle,
\]

with \(\lvert\alpha\rvert^{2}+\lvert\beta\rvert^{2}=1\), \(P(\mathrm{Up})=\lvert\alpha\rvert^{2}\), \(P(\mathrm{Down})=\lvert\beta\rvert^{2}\). Three-class predictions add an orthogonal neutral basis state.

Amplitudes are learned from historical frequencies or from a classical probability estimator:

\[
\alpha=\sqrt{P(\mathrm{Up})},\qquad \beta=\sqrt{P(\mathrm{Down})},
\]

taking the nonnegative real root. Encoding classical probabilities as amplitudes is a change of representation. It does not create a quantum advantage.

Additional constructions, each with an explicit meaning:

- **Complex embedding.** \(z(t)=\mathrm{Magnitude}(t)\,e^{i\,\mathrm{Angle}(t)}\). The phase is the effort–response angle already defined in polar form. The PSD kernel is the linear kernel of \((\mathrm{Re}\,z,\mathrm{Im}\,z)\) together with the remaining real features. Interference is not invoked.
- **Density matrix.** Neighbor outcomes as basis states produce \(\rho=\sum_{i}w_{i}\lvert c_{i}\rangle\langle c_{i}\rvert/\sum_{i}w_{i}\). Class probability is \(\mathrm{Tr}(\rho\Pi_{c})\). For orthogonal outcome states this equals the classical similarity-weighted frequency. Off-diagonal terms are zero unless a coherent mixture is defined; the implementation records the equivalence.
- **Projection operators.** \(\Pi_{c}=\lvert c\rangle\langle c\rvert\).
- **Tensor-product features.** Effort features and response features may be combined by an outer product, which is a classical polynomial feature map.

Phase, interference, and entanglement are not treated as market mechanisms. A complex or tensor representation is retained only as a candidate feature map, to be compared with classical kernels on the same folds.

Quantum hardware is not used.

---

## 11. Spatiotemporal footprint extension

At price level \(p\) inside candle \(t\),

\[
X(t,p)=\bigl(E(t,p),R(t,p),V(t,p)\bigr).
\]

\[
\begin{aligned}
V(t,p)&=\mathrm{buy}(t,p)+\mathrm{sell}(t,p),\\
E(t,p)&=\frac{\mathrm{buy}(t,p)-\mathrm{sell}(t,p)}{V(t,p)+\varepsilon}.
\end{aligned}
\]

Price levels are aligned with the same tick rule as `src/footprint/tick-size.ts`, so stored and computed levels share one grid.

If timestamped trades are available, local response is event-based: the price change over the subsequent trades inside the same completed candle after aggressive execution at that level. If trades are absent, the local response is a **candle-close proxy**:

\[
R_{\mathrm{proxy}}(t,p)=\frac{\mathrm{Close}(t)-p}{\mathrm{ATR}(t-1)+\varepsilon}\cdot\mathbf{1}[\mathrm{Low}(t)\le p\le\mathrm{High}(t)].
\]

The proxy records where the candle finished relative to the level. It is not an event-time impact measurement.

The spatiotemporal vector stores, on a tick grid relative to the current close:

- local effort, proxy or event response, and volume;
- volume centroid and concentration;
- migration of the centroid relative to the previous candle;
- volume previously executed at the current close price inside the lookback;
- gained territory: levels between the previous close and the current close;
- retained territory: whether the close remains beyond levels gained earlier in the window.

Spatial comparison uses an RBF kernel on this vector, optionally with temporal weighting across a short stack of footprint states. The representation stays centered on effort and response at price, rather than adding unrelated technical indicators.

---

## 12. Prediction target

At the close of candle \(t\), the primary target is the next structural displacement

\[
Y^{\mathrm{struct}}(t+1)=\mathrm{Close}(t+1)-\mathrm{Close}(t).
\]

The internal alternative is evaluated separately:

\[
Y^{\mathrm{internal}}(t+1)=\mathrm{Close}(t+1)-\mathrm{Open}(t+1).
\]

The neutral band is volatility-adjusted using ATR known at the prediction time:

\[
\mathrm{ATR}_{t}=\mathrm{priorATR}(t+1),
\]

which uses true ranges of candles before \(t+1\), all completed at the close of \(t\).

\[
\begin{aligned}
\mathrm{Up} &\iff Y>\tau\,\mathrm{ATR}_{t},\\
\mathrm{Down} &\iff Y<-\tau\,\mathrm{ATR}_{t},\\
\mathrm{Neutral} &\iff \lvert Y\rvert\le \tau\,\mathrm{ATR}_{t}.
\end{aligned}
\]

The default \(\tau\) is \(0.15\). The estimator returns class probabilities, expected displacement, predictive uncertainty (entropy and neighbor dispersion), and an abstention flag when the state is out of distribution.

---

## 13. Models

| Model | Representation |
| --- | --- |
| M0 | Historical class frequencies on the training fold |
| M1 | Price-only: recent ATR-normalized structural returns |
| M2 | Delta-only: sequential normalized effort and signed delta scale |
| M3 | Current candle effort and response, plus preserved magnitude |
| M4 | Sequential effort–response features with multinomial logistic regression |
| M5 | Classical Hilbert-space similarity retrieval |
| M6 | RKHS kernel-weighted model |
| M7 | Regularized state evolution operator with a displacement readout |
| M8 | Spatiotemporal footprint similarity model |
| M9 | Quantum-inspired amplitude / density / complex-embedding model |

All models use the same target definition and the same chronological evaluation timestamps.

---

## 14. Validation protocol

- Walk-forward evaluation with expanding or rolling training history.
- A training sample is usable only after its outcome candle has closed inside the information set.
- An embargo of \(N\) bars separates the end of a fitting window from the first scored prediction when windows would otherwise share candles with unresolved labels. Scored predictions may use later completed outcomes only after those outcomes are observable.
- Standardization, expected-response coefficients, kernel bandwidth, and class priors are fit on past data only.
- Hyperparameters, when searched, are selected on an inner chronological split of the training window and then frozen.
- Overlapping windows are not treated as independent samples in significance tests; paired tests use one prediction per timestamp.

Metrics: balanced accuracy, macro F1, log loss, Brier score, expected calibration error, and prediction stability (mean absolute change in \(P(\mathrm{Up})\) and class-flip rate).

Also reported: feature ablation, kernel sensitivity, lookback sensitivity, calibration curves, regime splits, and out-of-sample scores.

Regime splits are causal: volatility regime from the percentile of prior ATR, and directional persistence from the sign consistency of recent structural returns known at \(t\).

Statistical comparison uses McNemar’s test on paired correctness and a block bootstrap of log-loss differences.

**No performance number is reported unless it was computed by this protocol.** Synthetic experiments measure whether the pipeline recovers structure that was deliberately placed in the generator. They are not evidence of market predictability. Real footprint history is required before any market-performance conclusion.

---

## 15. Assumptions

1. Aggressive buy and sell volume in the footprint bar are valid proxies for aggressive effort.
2. ATR-normalized body displacement is a usable response measure at candle resolution.
3. Completed candles are the decision clock. Intra-candle features are not used unless the candle has closed.
4. Finite-dimensional Euclidean geometry is sufficient for the classical state. Infinite-dimensional structure appears only through kernels.
5. Historical similarity is informative only to the extent that the effort–response process is locally recurrent. Nonstationarity can invalidate that recurrence.
6. Liquidity interpretations of geometric regimes are hypotheses.

---

## 16. Limitations

- Candle aggregation hides the path of trades inside the bar. Local response without timestamps is a proxy.
- Normalized effort removes size; magnitude features reduce but do not eliminate that loss.
- Rolling windows induce mechanical state motion. Window velocity must not be read as pure market dynamics.
- Linear operators are local approximations and degrade across regime changes.
- Similarity retrieval cannot forecast reliably outside the historical support; abstention is the designed response.
- Class labels depend on the neutral threshold \(\tau\).
- Kernel methods can overfit small training windows; bandwidth is estimated from training distances and still requires sensitivity analysis.
- Encoding probabilities as quantum amplitudes does not increase information.
- Synthetic recovery is a software and geometry check, not a market result.
- The repository does not ship a historical footprint sample. Market evaluation stays pending until such data are supplied.

---

## 17. Architecture

The research module is TypeScript and reuses existing footprint definitions rather than replacing the engine.

```text
FootprintBar / JSON / CSV
        ↓
FootprintData            tick alignment, level records, optional trades
        ↓
EffortResponseEncoder    A, B, D, V, E, R, internal/structural response, ATR
        ↓
SequentialStateEncoder   Ψ(t) in R^{2N}, magnitude channels, order preserved
        ↓
HilbertSpaceEmbedding    inner product, norms, angles, projections, geometry
        ↓
KernelSimilarity         linear, polynomial, RBF, temporally weighted PSD kernels
        ↓
TrajectoryRetriever      causal neighbors, trajectory match, OOD flag
        ↓
EvolutionOperator        ridge map, DMD, EDMD, kernel Koopman diagnostics
        ↓
ProbabilityEstimator     nonnegative similarity weights, priors, uncertainty
        ↓
WalkForwardValidator     chronological folds, leakage controls, metrics
        ↓
StateSpaceVisualizer     state space, trajectories, kernels, spectra, probabilities
```

Supporting modules: expected-response fit, spatiotemporal encoder, quantum-inspired maps, model zoo M0–M9, synthetic generator, incremental completed-candle updater, experiment runner.

Real-time updates consume one newly completed candle, compute that candle’s features from the stored prior ATR window, append the sequential state, and avoid recomputing the full history.

---

## 18. Experimental plan

**Phase 1.** Build candle effort–response states and verify geometric identities on synthetic vectors.

**Phase 2.** Build sequential states for each lookback and trajectory features, including the window-shift diagnostic. Confirm that the two example contexts remain distinct.

**Phase 3.** Retrieve causal historical contexts and estimate next-candle probabilities, including the no-neighbor case.

**Phase 4.** Compare linear, polynomial, RBF, and temporally weighted kernels.

**Phase 5.** Fit evolution operators and record spectra without imposing unitarity.

**Phase 6.** Extend to footprint levels, labeling candle-close responses as proxies.

**Phase 7.** Fit quantum-inspired maps and compare them with classical baselines. Report equivalence where the construction reduces to classical probabilities.

**Ablations.** Remove effort, remove response, destroy temporal order, remove magnitude channels, remove unexpected response.

**Sensitivity.** Lookbacks \(\{3,5,10,20,50\}\); RBF gamma multipliers; polynomial degree.

**Decision rule for the primary question.** Hilbert geometry is considered to add information only if M5 or M6 improves proper scoring rules (log loss, Brier) and calibration relative to M4 on the same out-of-sample timestamps, with a paired significance check, on real footprint history. Until that measurement exists, the question remains open.

---

## 19. Data contract with the existing engine

A footprint bar provides `time`, `open`, `high`, `low`, `close`, `totalBuy`, `totalSell`, and `levels` as `{price, buy, sell}` or `[price, buy, sell]`. Wire bars (`t,o,h,l,c,tb,ts,lv`) are accepted. Aggressive buy and sell volumes are `totalBuy` and `totalSell`, matching the footprint aggregator.

ATR, true range, and tick size follow the TypeScript definitions so research features remain comparable with dashboard effort–response calculations in `delta-progress.ts` and `displacement-cvd.ts`.
