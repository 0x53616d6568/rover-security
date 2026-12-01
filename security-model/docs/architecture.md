# Architecture and implementation status

Documented on 2026-11-30. This describes the Python implementation in
`security-model/`, not a deployed rover defense.

## Purpose and status

The pipeline measures command-stream behavior, learns a synthetic normal baseline,
and compares model alerts with explicit protocol and temporal rules. Every dataset
and result produced so far is **SIMULATED**. No real-driver dataset or hardware
validation has been used.

| Capability | Current state |
|---|---|
| Normal driving and attack generators | Implemented, reproducible from seeds |
| Causal window features | Implemented, 14 numerical inputs |
| Normal-only Isolation Forest | Trained and saved locally |
| Held-out normal calibration | Implemented, independent sessions |
| Model-only evaluation | Implemented, window-level results |
| Stateful deterministic rules | Implemented as an offline monitor |
| Model/rules comparison | Implemented on fresh simulated sessions |
| STOP/disarm bypass | Implemented in offline rule/combined analysis |
| Live BLE/MQTT gateway or firmware integration | Not implemented by this pipeline |
| Authentication, strikes, quarantine, broker migration | Not implemented |
| Watchdog, physical motor safety, real-time latency validation | Not implemented or established here |
| EMA sequence predictor or attack probabilities | Not implemented |

The original checkout did not contain the previously referenced Python `Guard`
or its claimed 13 tests. The current `RuleMonitor` is a new offline component;
those historical claims are not evidence for its behavior.

## Data flow

```mermaid
flowchart TD
    A[Normal driving simulation] --> B[Normal training sessions]
    A --> C[Separate normal calibration sessions]
    B --> D[14 causal window features]
    D --> E[Fit Isolation Forest]
    C --> F[Calibration feature windows]
    E --> G[Score calibration windows]
    F --> G
    G --> H[Freeze estimator and quantile threshold]
    H --> I[Trusted local model artifact]
    J[New normal and attack sessions] --> K[Arrival time and wire payload]
    K --> L[Window feature extractor]
    K --> M[Stateful rule monitor]
    I --> N[Batch scoring of causal windows]
    L --> N
    N --> O[Model flag]
    M --> P[Rule flag and reasons]
    O --> Q[Safety bypass then flag union]
    P --> Q
    Q --> R[CSV observations and JSON evaluation]
```

Training, calibration, and testing are separated by whole sessions. Adjacent
one-second windows overlap, so random splitting of individual windows would leak
nearly identical histories between splits. Attack data never enters fitting or
calibration. Labels and absolute sequence numbers are not model inputs.

The baseline experiment fits a model and evaluates it. The defense experiment
loads that fixed artifact and compares it with rules on new seeds. It does not
retrain or change the threshold. Model scores are computed in batches for
efficiency; each feature window still contains only arrivals up to its timestamp.

## Source map

Paths below are relative to `security-model/`.

| Source | Responsibility |
|---|---|
| `sim/simulate_driving.py` | Normal phase template, jitter, slew, CSV writer and CLI |
| `sim/simulate_attacks.py` | Five offline injections with per-frame labels |
| `sim/simulate_phone_control.py` | Normal control with phone-style cadence and intent steps |
| `rover_guard/config.py` | Frozen simulation/feature configuration and validation |
| `rover_guard/features.py` | Wire decoder, feature windows, CSV extraction and CLI |
| `rover_guard/model.py` | Session validation, normal-only fitting, scoring, artifact persistence |
| `rover_guard/experiment.py` | Baseline dataset generation, fitting, calibration, evaluation |
| `rover_guard/rules.py` | Experimental rule configuration and stateful monitor |
| `rover_guard/defense_experiment.py` | Fixed-model replay, bypass, flag union, comparison reports |
| `hf_space/service.py` / `hf_space/app.py` | Bounded CSV inference and Gradio UI for local use or Hugging Face Spaces |
| `hf_static/` | Deployed browser UI, worker, portable forest scorer and rule/feature implementation |
| `tools/prepare_hf_static.py` / `tools/verify_hf_static.py` | Tree-to-JSON export and JavaScript/Python score and decision parity checks |
| `tools/prepare_hf_space.py` / `tools/publish_hf_space.py` | Minimal deployment bundle and authenticated Space upload |
| `tools/export_csv_data.py` | CSV/ZIP packaging, fitting/calibration matrices, manifest and reconstructed-feature verification |
| `tools/export_excel.py` | Optional formatted Excel export of datasets and results |
| `tools/validate_excel.py` | Workbook integrity, source row counts, filters, frozen panes and numeric checks |
| `tests/test_simulation_and_features.py` | Simulator and feature invariants |
| `tests/test_model_pipeline.py` | Split isolation, calibration, scoring, artifacts, baseline run |
| `tests/test_rules_and_defense.py` | Rule state, safety bypass, normal controls, comparison run |

## Public interfaces

| Interface | Inputs and output |
|---|---|
| `simulate_driving(duration_s=60, seed=7, config=None)` | Iterator of labeled normal command dictionaries |
| `write_driving_csv(path, duration_s=60, seed=7, config=None)` | Exclusively creates CSV; returns command count |
| `simulate_attack(kind, duration_s=60, seed=301, config=None, onset_s=5)` | Iterator of labeled injected command dictionaries |
| `simulate_phone_control(duration_s=60, seed=475, config=None)` | Iterator of normal phone-style controls |
| `CommandFrame.from_wire(timestamp_s, frame)` | Decodes a command or raises `ValueError` |
| `WindowFeatureExtractor(config=None).update(frame)` | `FeatureWindow` or `None` during warmup/sparse history |
| `FeatureWindow.as_vector()` | Values in exact `FEATURE_NAMES` order |
| `extract_csv(input_path, output_path, config=None)` | Writes feature CSV; returns emitted window count |
| `extract_session(rows, config=None)` | Validates one session and returns a `FeatureSession` |
| `fit_detector(training, calibration, config=None, target_fpr=.01, seed=7, n_estimators=200)` | Keyword tuning arguments; returns `AnomalyDetector` |
| `AnomalyDetector.score(windows)` / `.flag(windows)` | NumPy scores / booleans for a nonempty window batch |
| `AnomalyDetector.save(path)` / `.load(path)` | Exclusive artifact creation / trusted local loading |
| `RuleMonitor(config=None).observe(frame)` / `.observe_wire(timestamp_s, wire)` | `RuleObservation` with reasons, bypass and hypothetical effective axes |
| `RuleMonitor.reset()` | Clears sequence, arrival and motion state for a trusted new session |
| `evaluate_defense(detector, rows, rule_config=None)` | Per-command observations for exactly one held-out session |
| `run_experiment(output_dir, ...)` | Generates a new baseline run and returns its report |
| `run_defense_experiment(model_path, output_dir, ...)` | Generates a new fixed-model comparison and returns its report |

There are no CLI entry points for the attack or phone-style generators themselves;
the experiment modules call their Python APIs.

## Relationship to the app, firmware, and older design

The phone app's [`useRover.ts`](../../apps/web/src/app/useRover.ts) schedules a
150 ms cadence throughout an armed manual session, including neutral keepalives
while idle. Releasing the joystick sends one immediate neutral command; movement
writes use the cadence loop.
[`command.ts`](../../apps/web/src/protocol/command.ts) clamps axes and writes
three decimal places. The phone-style control approximates that cadence,
quantization and abrupt intent; it does not reproduce immediate neutral-release writes,
BLE queueing, or human driving behavior.

The firmware's
[`rover_controller.cpp`](../../firmware/src/rover_controller.cpp) validates fields
and checks sequence ordering before its STOP/disarm branch, with an explicit
STOP/sequence-zero recovery when the previous sequence was UINT32_MAX. The
offline monitor bypasses decoded safety commands but does not rebase its sequence
history for rollover. These contracts differ. The model work has not changed or verified
the firmware's behavior on hardware. Offline bypass tests do not prove that a
rover executes a stale-sequence STOP.

The [broker architecture proposal](../../docs/ai-powered-broker-and-illogical-command-defense.md)
describes a broader future system. Its EMA predictor, probability-like score,
0.85 example threshold, isolation and broker shift are not implemented by this
model. The actual score, threshold and measured limitations are defined in
[training and evaluation](training-and-evaluation.md) and [results](results.md).
