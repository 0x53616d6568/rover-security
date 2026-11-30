# Training, calibration, evaluation, and artifacts

Implementation: [`model.py`](../rover_guard/model.py),
[`experiment.py`](../rover_guard/experiment.py), and
[`defense_experiment.py`](../rover_guard/defense_experiment.py).

## Why a normal-only model

The current experiment asks whether command histories resemble the generated
normal driving distribution. Isolation Forest is used as an unsupervised anomaly
scorer, not a classifier trained on attack labels. Trees isolate samples through
feature splits; samples that are easier to isolate tend to receive higher scores
under this project's sign convention. A score does not identify an attacker or
prove a physical hazard.

The model accepts all 14 features directly. There is no standardization pipeline,
feature selection, PCA, EMA predictor, supervised classifier, or neural network.
No hyperparameter search is implemented.

## Fit and calibration procedure

1. Generate separate normal sessions for training and calibration.
2. Extract windows separately within each session.
3. Validate nonempty sessions, nonempty windows, unique session IDs within each
   split, and no session-ID overlap between training and calibration.
4. Require `dataset=SIMULATED_NORMAL` for both splits. The current fitting API
   does not directly accept a real-data provenance label; real recording support
   requires an explicit ingestion/provenance change, not relabeling recordings
   as simulated data.
5. Require each feature dictionary to contain exactly the 14 expected keys.
   Construct columns using `FEATURE_NAMES`, independent of dictionary insertion
   order. Reject nonfinite values and values outside float32 range.
6. Fit `IsolationForest(n_estimators=200, contamination="auto", random_state=7,
   n_jobs=1)` by default. Other estimator arguments retain scikit-learn defaults;
   the model artifact preserves the fitted estimator.
7. Score only held-out normal calibration windows and choose the threshold.
8. Freeze the estimator, feature configuration and threshold before testing.

The Python fitting API can change tree count, forest seed and target rate.
The baseline CLI exposes forest seed and target rate, but not tree count.
`--seed` changes the forest randomness; it does not change the experiment's
fixed data-seed ranges.

## Score and threshold

```python
anomaly_score = -estimator.score_samples(feature_matrix)
threshold = np.quantile(calibration_scores, 1 - target_fpr, method="higher")
flagged = anomaly_score > threshold
```

Higher scores mean more unusual under the fitted model. They are not probabilities,
and the older architecture's example value 0.85 is not an operational threshold.
The baseline uses `target_fpr=0.01`, an upper 99th-percentile threshold. Strict
comparison leaves threshold ties unflagged. The API accepts targets in `[0,1)`;
a target of zero chooses the maximum calibration score.

The `higher` quantile is an observed order statistic. The empirical flagged
fraction of the calibration sample is at most the requested target, but that
does not guarantee the same rate on new sessions. Highly overlapping windows
are correlated. Sample counts cannot be treated as independent trials.

The learned estimator's built-in `predict`/`decision_function` threshold is not
used by `AnomalyDetector.flag`; this project applies its own calibration threshold
to `-score_samples`.

## Dataset splits

All default sessions last 60 seconds. Baseline and defense run functions require
a finite duration greater than six seconds; the default attack onset is five.

| Experiment | Role/control | Seeds | Sessions |
|---|---|---|---:|
| Baseline | Normal training | 1-8 | 8 |
| Baseline | Normal calibration | 101-104 | 4 |
| Baseline | Held-out normal | 201-204 | 4 |
| Baseline | Held-out periodic normal | 251-252 | 2 |
| Baseline | Five attack kinds, two sessions each | 301-302 per kind | 10 |
| Defense | Fresh normal | 401-404 | 4 |
| Defense | Fresh periodic normal | 451-452 | 2 |
| Defense | Fresh phone-style normal | 475-476 | 2 |
| Defense | Five attack kinds, two sessions each | 501-502 per kind | 10 |

The baseline generates 28 sessions including fitting/calibration. The defense
generates 18 test sessions and reuses the saved baseline model. Attack kinds
have distinct IDs even where they use the same seed. Sharing an underlying
simulator template limits independence despite using separate seeds.

Evaluation rejects any session ID already recorded in fitting/calibration
metadata. The fixed runners choose the documented ranges; they do not maintain
a global registry that prevents future manual reuse of a test set. Once results
have informed changes, treat that test set as development evidence and reserve
new sessions for the next independent evaluation.

## Evaluation units and denominators

For either unit, a true positive is a flagged injection-period observation; a
false negative is an unflagged injection-period observation. A false positive
is a flagged normal/pre-onset observation, and a true negative is unflagged.

```text
normal false-positive fraction = FP / (FP + TN)
attack recall                 = TP / (TP + FN)
first flag latency            = first flagged attack timestamp - configured onset
```

Undefined fractions and undetected first-flag latency are JSON `null`, not zero.
Group fractions sum counts across sessions before dividing; they are weighted
by observation count rather than an unweighted average of session percentages.

| Result | Unit and behavior |
|---|---|
| Baseline `evaluation` | Emitted feature windows only; no initial warmup observations; raw model flags can include STOP/disarm windows |
| Defense `evaluation` | Every raw command, including warmup; model flag is false where no score exists; decoded STOP/disarm bypass model/rule/combined flags |
| Defense `motion_only_evaluation` | Same command analysis after removing decoded STOP/disarm rows; warmup motion commands can still be unscored |

Baseline attack labels are derived from window timestamp relative to onset.
Defense labels come from each row's `attack_active`. Neither excludes the first
mixed window after onset. All-command attack recall counts injection-period
safety commands as missed labels because they deliberately bypass alerts.
Motion-only results remove that effect, but do not imply real-world security.

First-flag latency measures simulated time to an alert, not CPU inference time,
network latency, physical stopping distance, or sustained containment. A single
early flag can coexist with low overall recall. No strike or alert latch is
applied to inflate subsequent detection counts.

## Model artifact

`model.joblib` contains a Python dictionary:

| Key | Contents |
|---|---|
| `schema_version` | Currently 1 |
| `feature_names` | Exact ordered 14-feature tuple |
| `config` | All `GuardConfig` fields |
| `threshold` | Frozen finite calibration threshold |
| `estimator` | Fitted Isolation Forest, including its parameters and trees |
| `metadata` | Versions, seed, tree count, target rate, session IDs, counts, constant features, provenance, score definition |

Metadata records scikit-learn and NumPy versions, not a full dependency lock.
Loading verifies schema version, feature order, exact scikit-learn version,
estimator type/feature count, finite threshold and valid feature configuration.
It does not authenticate the artifact or promise compatibility across arbitrary
NumPy/Python versions. Preserve the environment for reproducibility.

Joblib uses pickle: load only trusted local artifacts. Schema checks happen
after deserialization and do not make an untrusted pickle safe. SHA-256 in the
defense report records source identity; it is not a digital signature.

Saving uses exclusive creation. Baseline/defense runs refuse an existing output
directory. They are not transactional: an error can leave a partial new directory.
Inspect such a run and use a fresh directory after correcting the issue.

## Run outputs

| Artifact | Baseline | Defense |
|---|---|---|
| `model.joblib` | Newly fitted model | Bundled copy of the fixed detector |
| `report.json` | Configuration, fitting metadata, split manifest, grouped/per-session window metrics, limitations | Same model metadata/threshold, rules, source-model hash, manifests, all-command and motion-only metrics, limitations |
| `scores.csv` | Held-out windows only | Every command in the new test sessions |
| `raw/*.csv` | All fitting, calibration and test inputs | New test inputs |
| `features/*.csv` | Derived windows for all sessions | Not separately written; regenerate from raw inputs if needed |

Baseline score fields:

```text
group,dataset,session_id,timestamp_s,attack_active,anomaly_score,flagged
```

Defense score fields:

```text
group,dataset,session_id,timestamp_s,attack_active,safety_bypass,rule_reasons,
rules_flagged,model_score,model_scored,model_raw_flagged,model_flagged,combined_flagged
```

`model_score` is empty in CSV when unscored. `model_scored` distinguishes an
unavailable score from an ordinary unflagged score. `model_raw_flagged` retains
pre-bypass measurements, `model_flagged` applies the safety bypass, and
`combined_flagged` is the union of the effective model and rule flags. Multiple
rule reasons are joined by `|`; reason totals are not exclusive frame counts.

Reports retain per-session first-flag latency, while group aggregates retain
session entries rather than reporting an overall average latency.

Generated runs under `security-model/runs/` are ignored by Git. The checked-in
[results snapshot](results/verified-results.json) preserves summary evidence
without committing raw datasets or binary estimators. Local full reports remain
the source for detailed session analysis.
