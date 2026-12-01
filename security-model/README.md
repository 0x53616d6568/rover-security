# RoverX offline command anomaly model

**Status as of 2026-12-01:** offline simulation and CSV inference; no live
rover enforcement or hardware validation. The full suite has 100 passing tests
with the optional Hugging Face/Gradio dependencies installed. The private
[Hugging Face Space](https://huggingface.co/spaces/cha3chouti/roverx-guard) is deployed
using browser-based static inference; sign in with the owning account to access it.
Combined detection improves on several synthetic attacks, but phone-style normal
commands still produce a 16.33% false-positive rate.

## Documentation index

| Document | Contents |
|---|---|
| [Hugging Face Spaces](docs/hugging-face.md) | CSV inference app, deployment bundle, local testing, account login and publishing |
| [AI anomaly model API](docs/ai-model.md) | Direct model API, fit/calibration behavior, scoring, metadata and trusted-artifact requirements |
| [Architecture and implementation status](docs/architecture.md) | Data flow diagram, source map, APIs, app/firmware boundaries, implemented versus proposed behavior |
| [Data and features](docs/data-and-features.md) | Wire/CSV contracts, simulation phases, attacks, phone-style controls, all 14 formulas, shared defaults |
| [Training and evaluation](docs/training-and-evaluation.md) | Normal-only fitting, calibration, split seeds, metric denominators, artifact/report schemas |
| [Rules and integration](docs/rules-and-integration.md) | Thresholds, reason codes, state transitions, STOP/disarm bypass, failure and integration boundaries |
| [Verified results](docs/results.md) | Environment, baseline/comparison tables, motion-only results, latency interpretation and known blind spots |
| [Developer runbook](docs/runbook.md) | Installation, full/smoke runs, CLI reference, CSV/ZIP and Excel exports, Python examples, tests and troubleshooting |
| [Decisions and next steps](docs/next-steps.md) | Current decisions, unresolved limitations, real-data work and future integration priorities |
| [Versioned result evidence](docs/results/verified-results.json) | Exact aggregate counts, configurations, source hashes and per-session first-flag latencies |

The sections below provide a quick reference. The linked documents describe the
full implementation and distinguish current evidence from future work.

Includes simulated driving, window features, synthetic attack scenarios,
normal-only Isolation Forest training, calibration, and offline evaluation.
All generated data and derived results are **SIMULATED**, with no hardware validation.
The existing `Guard` and its 13 tests were not present in this checkout, so
their behavior and results cannot be verified here. No Guard rules are changed.

## Run in PowerShell

From the repository root, use the existing virtual environment explicitly:

```powershell
.\.venv\Scripts\python.exe -m pip install -r security-model\requirements-dev.txt
Set-Location security-model
..\.venv\Scripts\python.exe -m sim.simulate_driving --duration 60 --seed 7
..\.venv\Scripts\python.exe -m rover_guard.features data\sim\SIMULATED_normal_seed7.csv
..\.venv\Scripts\python.exe -m pytest -v
```

With the default configuration and seed 7, the verified simulated output is:

```text
SIMULATED ONLY: wrote 1196 command frames to ...\data\sim\SIMULATED_normal_seed7.csv
Wrote 1176 windows with 14 features to data\sim\SIMULATED_normal_seed7_features.csv
```

Generation and feature extraction require only Python 3.10+ standard-library
modules. Model training additionally requires the packages in
`security-model/requirements.txt`; pytest is needed for tests. Installing those
packages requires access to a package index. Running the pipeline uses no network,
rover connection, or credentials. Commands refuse to overwrite existing CSV files; use a
different seed or `--output` for subsequent runs.

The simulation prints the number of frames (about 1,200 for 60 seconds at
20 Hz) and writes `data/sim/SIMULATED_normal_seed7.csv`. The first row looks like:

```csv
dataset,session_id,timestamp_s,ver,seq,arm,fwd,turn,stop,phase,frame
SIMULATED_NORMAL,SIMULATED-seed-7,0.0,1,0,0,0.0,0.0,0,disarmed,"CMD,1,0,0,0.000000,0.000000,0"
```

Normal-driving scenarios include disarming, forward acceleration, both turn
directions, neutral pauses, braking before reverse, and explicit STOP frames.
Arrival timestamps have jitter. Axis changes are slew-limited toward noisy
targets; STOP/disarm immediately zeros both axes. Seeds reproduce a session.
This simulator is a hypothesis of human driving, not evidence of how a real
driver or phone behaves. A model trained on it alone cannot establish field
performance. In particular, a phone may transmit perfectly periodic frames
while a human drives; regular timing alone does not establish an attack.

## Feature definitions

`rover_guard/config.py` contains the shared `GuardConfig` object. Pass a tuned
instance to `simulate_driving`, `WindowFeatureExtractor`, or `extract_csv`.
All measurement features use frames in the inclusive last-one-second window.
There is a one-second initial warmup, and at least two frames are required.
Only transitions with both endpoints inside the window contribute to rates.

| Feature | Definition |
|---|---|
| throttle_change_mean/max_per_s | Mean/maximum absolute forward-axis delta divided by its arrival gap |
| steering_change_mean/max_per_s | Mean/maximum absolute turn-axis delta divided by its arrival gap |
| steering_direction_flips | Changes between positive/negative steering outside the configurable deadband; neutral samples ignored |
| time_gap_mean_s / time_gap_variance_s2 | Mean and population variance of interarrival gaps |
| command_rate_hz | Number of transitions divided by their elapsed span |
| sequence_step_mean/min/max | Signed differences between adjacent sequence numbers |
| sequence_nonunit_fraction | Fraction of sequence steps other than +1, retaining replays, backsteps, and jumps |
| arm_zero_fraction / stop_fraction | Fractions of frames whose corresponding flag is 0 / 1 |

Equal arrival timestamps are allowed and their zero gaps retained. Only rate
denominators have a configurable positive floor. Excess window capacity raises
an explicit error rather than silently truncating burst statistics. Caller code
must handle parse/capacity errors through its existing protection policy.
Decreasing timestamps raise an error. Reset the extractor on a new connection
or session. Sequence steps are raw signed differences, with no inferred rollover
acceptance policy. Absolute sequence numbers and provenance labels are excluded
from the numerical feature vector.

The features CLI writes `data/sim/SIMULATED_normal_seed7_features.csv`, preserving
the dataset and session labels. Each row contains a timestamp, sample count,
and 14 numerical features. The timestamp must represent receiver arrival time,
not an attacker-controlled timestamp inside a payload. A large gap expires old
frames; no features are emitted until at least two frames are present again.

For later online integration:

```python
from rover_guard.config import GuardConfig
from rover_guard.features import CommandFrame, WindowFeatureExtractor

extractor = WindowFeatureExtractor(GuardConfig())
# Call on each received frame, using a monotonic receiver timestamp in seconds:
window = extractor.update(CommandFrame.from_wire(0.0, "CMD,1,0,1,0,0,0"))
if window is not None:
    vector = window.as_vector()  # Fixed FEATURE_NAMES ordering; no decision made.
```

This feature extractor makes no accept/drop decision. It measures STOP frames
without intercepting them. The STOP-always-passes policy must remain in the Guard
when integration is authorized. Guard integration, strikes, and quarantine remain
unimplemented. Attack data is for testing only, never training or calibration.

## Train and evaluate offline

From the repository root after installing `requirements-dev.txt`:

```powershell
Set-Location security-model
..\.venv\Scripts\python.exe -m rover_guard.experiment --output runs\baseline-seed7
..\.venv\Scripts\python.exe -m pytest -q
```

Each of 28 sessions lasts 60 seconds by default. Use `--duration 8` for a short
pipeline smoke run; such a run does not cover the complete driving template.
Use a new output directory for each run; existing directories are refused.
`--seed` controls the forest; the documented data seed ranges remain fixed.

| Split | Normal session seeds | Purpose |
|---|---|---|
| Training | 1-8 | Fit the Isolation Forest, normal data only |
| Calibration | 101-104 | Choose the threshold, normal data only |
| Test | 201-204 | Estimate held-out normal window false positives |
| Periodic normal test | 251-252 | Check legitimate perfectly regular arrivals |
| Attack test | 301-302 for each scenario | Measure injection-period recall and first flag latency |

Whole sessions are separated before feature extraction; overlapping windows
never cross splits. Each attack scenario starts after five seconds of normal
traffic. Scenarios alternate full forward/reverse, alternate full left/right
steering, insert a tenfold command flood with advancing sequences, replay the
last second of prior payloads, or make one sequence jump of 1,000,000. All operate
on in-memory synthetic rows. STOP payloads remain intact. Labels cover the
injection period including STOP frames and the first mixed normal/attack windows.
Feature CSVs preserve provenance; `scores.csv` adds the evaluation labels.

The anomaly score is `-IsolationForest.score_samples`: higher means more unusual,
**not an attack probability**. This follows the
[scikit-learn score convention](https://scikit-learn.org/stable/modules/generated/sklearn.ensemble.IsolationForest.html).
The threshold is the upper 99th percentile of normal calibration scores using
the `higher` quantile method, and a window is flagged only when its score is
strictly greater. `--target-fpr` changes that calibration target. It does not
guarantee that false-positive rate on new sessions. The architecture document's
example threshold of 0.85 is not assumed to be valid.

Each run writes these artifacts beneath its output directory:

- `model.joblib`: estimator, threshold, feature order, configuration, fitting
  session IDs, seed, and dependency versions.
- `report.json`: split manifest, raw/feature CSV paths, feature configuration,
  per-scenario confusion counts, normal false-positive fractions, injection-window
  recall, and per-session latency (null when there was no attack-period flag).
- `scores.csv`: every held-out window, its score, known simulation label, and flag.
- `raw/` and `features/`: replayable synthetic input and derived feature CSVs.

To score windows in offline code:

```python
from rover_guard.features import CommandFrame, WindowFeatureExtractor
from rover_guard.model import AnomalyDetector

# Only load a trusted local artifact: joblib uses pickle.
detector = AnomalyDetector.load("runs/baseline-seed7/model.joblib")
extractor = WindowFeatureExtractor(detector.config)
window = extractor.update(CommandFrame.from_wire(0.0, "CMD,1,0,1,0,0,0"))
if window is not None:
    score = detector.score([window])[0]
    flagged = score > detector.threshold  # Measurement only; no command policy.
```

Loading verifies the exact feature schema and scikit-learn version. Use the
artifact's feature configuration and reset the extractor between connections.

Normal simulations share a driving template, so even separate seeds cannot
establish generalization to real drivers. Sliding windows are strongly correlated;
reported counts are window-level observations, not independent trials. Perfectly
regular timing can be legitimate, and the periodic-normal result shows how the
model handles that shift.

Features constant in normal training are listed in
`report.json > model > constant_training_features`. Isolation Forest cannot
learn splits on them. In particular, sequence anomalies may receive ordinary
scores, so deterministic replay/sequence rules are still necessary. Keep missed
attacks and false positives visible; do not tune on this test set and reuse its
results as independent validation. Collect labeled real normal sessions and a
fresh test set before choosing any operational policy.

## Measured synthetic baseline

The full default run was verified with Python 3.11.9, scikit-learn 1.9.1,
NumPy 2.4.6, 200 trees, forest seed 7, and a 1% calibration target. Its threshold
was approximately 0.611865. At that baseline stage, the suite passed **51 tests**;
the full suite now includes rules and Hugging Face app checks and passes **100 tests**
when the optional Space dependencies are installed.

| Held-out scenario | Normal window false positives | Injection-window recall |
|---|---:|---:|
| Normal driving | 0.91% | N/A |
| Periodic normal driving | 0.59% | N/A |
| Throttle reversal | 0.00% before onset | 49.61% |
| Steering flutter | 0.00% before onset | 5.18% |
| Flood | 0.00% before onset | 67.97% |
| Replay | 0.00% before onset | 3.73% |
| Sequence jump | 0.00% before onset | 0.00% |

These are measurements of this simulator and fixed model, not rover security
performance. The low recall rules out using this baseline alone for enforcement.
The offline rules described below address sequence, rate, and axis-change checks.
Real normal-driving recordings and a new held-out test set are still needed
before operational integration.

## Offline rules and combined evaluation

An experimental `RuleMonitor` now checks protocol version, normalized axis bounds,
sequence replay/backsteps, sequence jumps above 1000, more than 60 arrivals in an
inclusive one-second window, and axis slew above 3 forward / 4 steering units per
second. These limits are assumptions requiring real-driver validation. The rate
history is bounded and includes rejected and malformed arrivals. Slew references
the last command that passed the rules, or a normalized safety command.

Decoded STOP and disarm commands bypass alerts and mean zero axes, including
unusual finite payloads. They do not authorize invalid sequence jumps or clear
replay history. Structurally valid bounded sequence steps advance sequence state
even when a rate or slew check flags a frame. Reset only for a trusted new session;
the first frame establishes state and rollover is not automatically accepted.
Malformed payloads cannot be treated as decoded safety commands.

From `security-model`, evaluate the saved model without retraining:

```powershell
..\.venv\Scripts\python.exe -m rover_guard.defense_experiment --model runs\baseline-seed7\model.joblib --output runs\defense-seed7
```

This uses new normal seeds 401-404, periodic controls 451-452, phone-style controls
475-476, and attack seeds 501-502. The phone-style control models a 150 ms heartbeat,
three-decimal axes, and abrupt legitimate intent changes. The current app uses
the cadence loop for movement and sends neutral immediately on joystick release;
this control is a hypothesis, not a full app emulator.

The new run bundles the unchanged model, raw inputs, per-command scores and rule
reasons, and a report comparing model, rules, and their union. All-command metrics
include warmup and safety commands; separate motion-only metrics exclude safety
commands. Raw model flags on safety commands remain diagnostic, while combined
flags always honor the bypass. Feature/scoring errors abort evaluation.

This is offline shadow analysis: there is no forwarding, motor actuation, live
Guard integration, strikes, authentication, or watchdog. Firmware behavior is
unchanged. The full automated suite currently passes **100 tests** with optional
Space dependencies installed; the original rule-stage suite had 82 tests.

The default 60-second fixed-model comparison produced the following all-command
results on the new seeds. These denominators differ from the earlier window-only
baseline, so the earlier percentages are not directly comparable.

| Scenario | Model recall | Rules recall | Combined recall |
|---|---:|---:|---:|
| Throttle reversal | 47.93% | 45.75% | 69.21% |
| Steering flutter | 5.59% | 45.75% | 48.57% |
| Flood | 58.51% | 90.21% | 90.52% |
| Replay | 2.46% | 94.86% | 94.86% |
| Sequence jump | 0.05% | 90.54% | 90.54% |

Combined normal false positives were 0.02% on the original driving template,
0.00% on periodic controls, and **16.33% on phone-style controls** (rules alone:
1.25%). The phone-style result exposes substantial model distribution mismatch.
These results support further offline development, not live enforcement. Next
work needs broader normal training profiles or actual recordings, followed by a
fresh held-out evaluation; do not retune against these test sessions.
