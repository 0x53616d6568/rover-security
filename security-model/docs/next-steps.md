# Limitations, decisions, and next steps

This is a development backlog, not implemented functionality or a deployment
approval. Current evidence is [documented separately](results.md).

## Decisions already reflected in code

| Decision | Reason |
|---|---|
| Train/calibrate on normal sessions only | Attack labels must not leak into the learned normal baseline or threshold |
| Split whole sessions before extraction | Adjacent windows share most observations |
| Use a held-out quantile threshold | A fixed probability-like value has no calibrated interpretation here |
| Retain signed sequence anomalies | Replay, duplicates and jumps must remain observable |
| Keep rules alongside the model | Constant normal features create model blind spots |
| Preserve safety intent in offline combination | STOP/disarm must not be suppressed by anomaly flags |
| Retain raw measurements even after rule flags | Filtering first would hide attacks and shift feature statistics |
| Add periodic/phone-style normal controls | Synthetic smooth 20 Hz driving is not the only legitimate command pattern |
| Use fresh defense test seeds with a fixed model | Separate the rule experiment from baseline fitting and prior attack evidence |
| Keep model output advisory/offline | Measured false alarms, recall and hardware evidence are insufficient for enforcement |

## Priority 1: broaden legitimate data

The current model/combined false-positive rate is 16.33% over all phone-style
commands. The original simulator's smooth 20 Hz trajectories are too narrow to
represent the app's possible cadence and intent changes.

Add documented normal development profiles covering cadence variation, quantized
axis steps, legitimate quick reversals, stops, neutral releases, event-driven
bursts, gaps, reconnects and different operator styles. Define what the actual
control system considers legitimate versus unsafe rather than infer intent from
timing regularity alone. Avoid making every normal profile resemble the attack
test or erasing meaningful protocol violations.

Plan collection of actual normal command arrivals with receiver timestamps,
operator/session identity suitable for splitting, transport/firmware version,
joystick intent and STOP events. Do not relabel recordings as `SIMULATED_NORMAL`:
extend the ingestion and provenance contract deliberately. Validate timestamps,
session boundaries and privacy handling before fitting.

## Priority 2: build a new independent evaluation

Treat the existing seeds and phone-style results as development evidence once
they influence a change. Reserve new sessions/operators/profiles for testing.
Keep training, calibration and test groups separate; distinguish simulator
variants from genuinely independent real drivers.

Evaluate each method on identical denominators and report normal false positives,
missed attacks, first-alert latency, score availability, safety bypass and
per-session variation. Add legitimate abrupt input and mixed/stopping/recovery
cases. Expand adversarial scenarios only for offline controlled evaluation; do
not assume results on five fixed generators cover other attacks.

## Priority 3: revisit features and temporal policy

Investigate the five constant training features and whether new legitimate data
provides meaningful variation. Examine the axis-alternation misses caused by
using last passing axes as the slew reference. Compare candidate temporal
measurements without confusing observed traffic with actual actuator state.

Recalibrate only on new held-out normal calibration sessions. Define acceptable
false-alarm and miss costs from the product context; no numerical operational
acceptance target has been agreed or validated. Do not tune to the published
attack table and present the same table as independent validation.

## Priority 4: define live shadow integration

Specify authenticated session boundaries, sequence anchors/rollover, receiver
clock, capacity handling, malformed-command response and model-unavailable
behavior. Review the firmware's sequence-before-STOP ordering against the desired
safety contract. Validate the independent STOP path and actual transport behavior.

Measure model/feature CPU time, memory, throughput and failure handling before
adding a live advisory observer. Current simulated first-alert delays are not
real-time performance measurements. Monitor score drift and false alarms while
leaving control authority with the established system.

## Deferred enforcement work

Live filtering, strikes and decay, quarantine, broker failover, MQTT signing,
autonomous isolation and an EMA predictor remain outside this implementation.
They require explicit specifications, failure analysis, real data and appropriate
integration validation. No milestone here authorizes motor testing or makes a
production-safety claim.
