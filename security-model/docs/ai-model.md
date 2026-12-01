# AI anomaly model API and artifact reference

Implementation: [`model.py`](../rover_guard/model.py),
[`features.py`](../rover_guard/features.py), and
[`config.py`](../rover_guard/config.py).

## Scope and limitations

The current AI component is an offline Isolation Forest that scores command-window
behavior. It is not a classifier, probability model, or operational attack
decision system.

- It is fitted only on `SIMULATED_NORMAL` command sessions.
- It accepts exactly 14 derived numerical features.
- It produces an anomaly score, where a larger value is more unusual.
- It does not accept or reject rover commands.
- It has no live hardware, broker, watchdog, or firmware integration.
- It has not been validated on real drivers or real rover traffic.
- Synthetic replay, flood, flutter, steering, and sequence tests are evaluation
  scenarios only.

The anomaly detector may support offline shadow evaluation, but it must not be
used as the sole live security decision. STOP/disarm policy belongs in explicit,
independently tested Guard rules.

## Data types

### `FeatureSession`

```python
@dataclass(frozen=True)
class FeatureSession:
    dataset: str
    session_id: str
    windows: tuple[FeatureWindow, ...]
```

`dataset` identifies the provenance of the session and `session_id` identifies
it uniquely within a split. `windows` contains the one-second feature windows
for the session.

Create a session from extracted rows with:

```python
from rover_guard.experiment import extract_session

session = extract_session(rows)
```

Training and calibration require nonempty sessions and nonempty window tuples.
Session IDs must be unique within a split.

### `AnomalyDetector`

```python
detector = fit_detector(training_sessions, calibration_sessions)
```

The returned `AnomalyDetector` combines:

| Field | Meaning |
|---|---|
| `estimator` | Fitted scikit-learn `IsolationForest` |
| `threshold` | Frozen empirical calibration threshold |
| `config` | `GuardConfig` used to interpret and extract features |
| `metadata` | Versions, seeds, provenance, session IDs and calibration counts |

## Training and calibration

### `fit_detector`

```python
from rover_guard.model import fit_detector

detector = fit_detector(
    training,
    calibration,
    config=config,
    target_fpr=0.01,
    seed=7,
    n_estimators=200,
)
```

Parameters:

| Parameter | Default | Contract |
|---|---:|---|
| `training` | required | Normal-only sessions used to fit the forest |
| `calibration` | required | Separate held-out normal-only sessions |
| `config` | `GuardConfig()` | Feature/extraction configuration saved with the model |
| `target_fpr` | `0.01` | Requested empirical upper quantile of normal calibration scores |
| `seed` | `7` | Random seed for `IsolationForest` |
| `n_estimators` | `200` | Number of isolation trees |

The function:

1. Requires all training and calibration sessions to use
   `dataset="SIMULATED_NORMAL"`.
2. Requires session IDs to be unique within each split.
3. Rejects overlap between training and calibration session IDs.
4. Builds a numeric matrix in the exact `FEATURE_NAMES` order.
5. Rejects missing or extra feature keys, nonfinite values, and values that
   cannot be represented by float32.
6. Fits `IsolationForest(contamination="auto", n_jobs=1)` on training windows.
7. Scores the held-out normal calibration windows.
8. Sets the threshold to the empirical `(1 - target_fpr)` quantile using the
   `higher` method.

Training and calibration session lists must contain whole sessions. Do not split
overlapping sliding windows between these roles. A target of zero selects the
maximum calibration score. Targets must be finite and in `[0, 1)`.

## Feature contract

The detector does not perform feature extraction. A caller must use
`WindowFeatureExtractor` or the CSV/experiment pipeline and pass `FeatureWindow`
objects to the detector.

The exact ordered feature names are:

```text
throttle_change_mean_per_s
throttle_change_max_per_s
steering_change_mean_per_s
steering_change_max_per_s
steering_direction_flips
time_gap_mean_s
time_gap_variance_s2
command_rate_hz
sequence_step_mean
sequence_step_min
sequence_step_max
sequence_nonunit_fraction
arm_zero_fraction
stop_fraction
```

Absolute timestamps, absolute sequence numbers, session IDs, labels, and phase
names are not included in the model vector. See
[Data and features](data-and-features.md) for formulas and window rules.

Use the saved detector configuration when extracting new features:

```python
from rover_guard.features import CommandFrame, WindowFeatureExtractor

extractor = WindowFeatureExtractor(detector.config)
window = extractor.update(
    CommandFrame.from_wire(
        timestamp_s=receiver_monotonic_seconds,
        frame="CMD,1,42,1,0.350000,-0.200000,0",
    )
)
```

Reset the extractor for every new trusted session or connection. Its
`timestamp_s` must be a finite, nonnegative, monotonic receiver arrival time.

## Scoring and flags

```python
scores = detector.score(windows)
flags = detector.flag(windows)
```

`score()` returns a NumPy array whose elements are:

```python
-IsolationForest.score_samples(feature_matrix(windows))
```

For a window:

```text
score > threshold  -> anomalous
score <= threshold -> normal
```

The strict comparison ensures exact threshold ties remain unflagged.
`detector.flag()` is a NumPy boolean array.

Scores are relative isolation values. They are **not** probabilities, confidence
values, threat classifications, or guaranteed rover risk estimates. An anomaly
does not identify an attacker and must not trigger a command decision by itself.

The implementation intentionally does not use
`IsolationForest.predict()` or `IsolationForest.decision_function()` for the
public flag result. Scoring uses the project's explicit sign convention and
calibration threshold.

## Offline usage example

```python
from rover_guard.features import CommandFrame, WindowFeatureExtractor
from rover_guard.model import AnomalyDetector

detector = AnomalyDetector.load("runs/baseline-seed7/model.joblib")
extractor = WindowFeatureExtractor(detector.config)

window = extractor.update(
    CommandFrame.from_wire(1.25, "CMD,1,42,1,0.350000,-0.200000,0")
)

if window is not None:
    anomaly_score = detector.score([window])[0]
    measurement_only_flag = detector.flag([window])[0]
```

The example performs measurement only. Do not forward its flag directly to
motors, discard commands, or change firmware behavior.

## Saving and loading artifacts

```python
detector.save("runs/baseline-seed7/model.joblib")
loaded = AnomalyDetector.load("runs/baseline-seed7/model.joblib")
```

`save()` creates the parent directory and refuses to overwrite an existing
`model.joblib` file. The serialized dictionary uses this schema:

| Key | Contents |
|---|---|
| `schema_version` | Artifact schema, currently `1` |
| `feature_names` | Exact ordered 14-name tuple |
| `config` | Dataclass fields serialized with `dataclasses.asdict` |
| `threshold` | Finite calibrated threshold |
| `metadata` | Dependency versions, seed, tree count, target rate, sessions, counts and provenance |
| `estimator` | Fitted `IsolationForest` |

`load()` rejects incompatible:

- artifact schema versions;
- feature names or ordering;
- scikit-learn versions;
- estimator types;
- estimator input dimensions; or
- nonfinite thresholds.

The guard currently validates the configuration by reconstructing `GuardConfig`.
Loading can require the saved scikit-learn and NumPy environments for reliable
pickle deserialization and estimator compatibility.

### Joblib security warning

`model.joblib` uses Python `pickle` through `joblib`. A pickle is executable
deserialization and is not a safe data format for untrusted files.

- Load model files only from trusted local paths.
- Do not download and load artifacts without an authenticity and integrity
  process.
- Do not assume the schema and version checks make an untrusted pickle safe.
- Treat hash or source identity as provenance, not a signature or authentication
  mechanism.

## Metadata

The metadata dictionary records:

- scikit-learn and NumPy versions;
- forest seed and tree count;
- calibration target;
- training and calibration session IDs;
- training and calibration window counts;
- calibration flag fraction;
- constant training features;
- provenance `SIMULATED_ONLY`; and
- score definition.

Constant features in normal training are listed explicitly. Isolation Forest
cannot learn a useful split from a feature that has no training variation.
The metadata does not establish real-world validity or contain a cryptographic
signature.

## Validation and testing

The model-specific tests cover session and feature validation, normal-only
training, disjoint session IDs, calibration targets, strict threshold ties,
artifact round trips, incompatible artifacts, and result metadata.

Run the model tests from `security-model`:

```powershell
..\.venv\Scripts\python.exe -m pytest tests\test_model_pipeline.py -v
```

For the complete offline pipeline and rule comparison, use the
[Developer runbook](runbook.md). For split and metric semantics, use
[Training and evaluation](training-and-evaluation.md).
