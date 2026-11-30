# Data, simulation, and feature contract

Implementation: [`features.py`](../rover_guard/features.py),
[`config.py`](../rover_guard/config.py), and [`sim/`](../sim/).

## Wire command and arrival time

```text
CMD,<ver>,<seq>,<arm>,<fwd>,<turn>,<stop>
CMD,1,42,1,0.350000,-0.200000,0
```

| Value | Decoder contract |
|---|---|
| Prefix and length | Exact `CMD` prefix, seven comma-separated fields after stripping outer whitespace |
| `timestamp_s` | Finite, nonnegative receiver arrival time in seconds |
| `ver` | Integer; supported-version policy is checked separately by rules |
| `seq` | Integer in `[0, 4294967295]` |
| `arm`, `stop` | Flags 0 or 1 |
| `fwd`, `turn` | Finite floats; finite out-of-range values are retained for measurement |

Malformed fields, NaN/infinity, invalid flags and invalid sequence ranges raise
`ValueError`. The decoder is not an authorization or complete firmware-validation
layer. For example, it intentionally retains `fwd=9` so feature/rule code can
observe the anomaly. The feature extractor itself makes no acceptance decision.

Use a monotonic clock at the receiving boundary. Do not trust a timestamp inside
an attacker-controlled payload. Raw CSV `frame` is the authoritative command;
the separate `ver`, `seq`, and axis columns are descriptive copies.

## Raw and feature CSVs

Normal simulation columns, in order:

```text
dataset,session_id,timestamp_s,ver,seq,arm,fwd,turn,stop,phase,frame
```

The experiment writers append `attack_kind,attack_active`. Those cells are empty
for normal rows. Attack rows use `dataset=SIMULATED_ATTACK`, a scenario-specific
session ID, and an integer `attack_active` label: 0 before onset and 1 afterward.
Normal rows use `dataset=SIMULATED_NORMAL`.

The feature CSV requires only `dataset,session_id,timestamp_s,frame` on input and
writes:

```text
dataset,session_id,timestamp_s,sample_count,<14 FEATURE_NAMES columns>
```

It preserves dataset/session provenance but does not copy `phase`, `attack_kind`,
or `attack_active`. Evaluation labels are separately written into score CSVs.
`extract_csv` resets on each change of the contiguous `(dataset, session_id)`
key. Keep each session contiguous; it does not reconcile interleaved fragments.

## Normal driving generator

The base generator uses Python's seeded random generator and repeats this phase
template. Durations receive random variation and targets receive factors between
0.8 and 1.2. These values describe simulated joystick intent, not measured speed,
steering angle, acceleration, or hardware limits.

| Phase | Nominal seconds | Arm | STOP | Forward target | Turn target |
|---|---:|---:|---:|---:|---:|
| disarmed | 1.5 | 0 | 0 | 0 | 0 |
| straight | 6 | 1 | 0 | 0.55 | 0 |
| left_turn | 5 | 1 | 0 | 0.35 | -0.55 |
| pause | 3 | 1 | 0 | 0 | 0 |
| right_turn | 5 | 1 | 0 | 0.40 | 0.55 |
| brake | 3 | 1 | 0 | 0 | 0 |
| reverse | 4 | 1 | 0 | -0.30 | 0 |
| stop | 2 | 1 | 1 | 0 | 0 |

Smoothed Gaussian hand noise perturbs nonzero targets. Neutral targets settle to
exact zero. Axes move toward targets at bounded slew, are clamped to `[-1,1]`,
and are serialized to six decimal places. STOP/disarm immediately zero axes and
noise. A frame within the final nominal sample period is forced to STOP.
Sequences start at zero and increase by one. Sample gaps equal the nominal period
plus clipped Gaussian jitter; seed and configuration reproduce the stream.

Periodic normal controls set timing jitter to zero. Perfectly regular traffic
is labeled normal, not an attack.

## Phone-style normal control

`simulate_phone_control` uses the same phase names but overrides the sample rate
to `1 / 0.15` Hz and sets timing jitter to zero. It selects phase targets with
seeded amplitude variation on phase changes and at intervals of at least two
seconds, holds those targets between changes, and writes three decimal places.
It bypasses the base generator's smooth axis trajectory, allowing legitimate
intent steps. STOP/disarm remain zero-axis commands.

This control tests a mismatch with the original smooth, 20 Hz training profile.
It does not model the app's immediate neutral-release writes, actual operator behavior,
packet loss, queueing, or hardware arrival timestamps.

## Attack generators

All scenarios begin with a normal seeded session. The default onset is five
seconds. The API requires a finite onset of at least one second and less than the
session duration, with pre-onset arrivals available for replay history.

| Kind | Injection after onset |
|---|---|
| `throttle_reversal` | Alternates forward axis between -1 and +1 on armed, non-STOP commands |
| `steering_flutter` | Alternates turn axis between -1 and +1 on armed, non-STOP commands |
| `flood` | Inserts nine additional arrivals within each eligible base interval; sequences still advance by one |
| `replay` | Cycles payload fields from the last second before onset, retaining their old sequence numbers |
| `sequence_jump` | Adds 1,000,000 to every subsequent sequence, producing one initial discontinuity |

The flood does not expand the final row because there is no following interval.
STOP frames retain their safe flags/axes; flood/jump scenarios can still change
their sequence metadata. Replay can replace non-STOP rows with recorded arm/STOP
flags. All rows at or after onset remain labeled as injection-period data,
including safety commands and mixed normal/attack feature windows. Labels express
scenario timing, not a claim that every labeled command is dangerous.

No generator sends traffic or connects to the rover. Attack data is evaluation
only, never training or calibration.

## Window behavior

The window is inclusive: `[current_timestamp - window_seconds, current_timestamp]`.
The first emission requires at least `window_seconds` elapsed since the first
arrival and at least two samples currently retained. Thereafter one feature
window can be emitted for each arrival. Only adjacent pairs with both endpoints
inside the current window contribute to transition statistics.

Equal timestamps are allowed and raw zero gaps are retained. Decreasing
timestamps raise before consuming that frame. Old samples expire on the next
arrival. After a large gap, emission resumes once two samples are present; the
initial warmup clock is not restarted. Call `reset()` to start a new session.

The extractor raises on exceeding `max_window_frames`; it does not silently
truncate a flood. Numerical model input must be finite and representable as
float32. The decoder's acceptance of finite axes does not guarantee that all
derived arithmetic will remain representable; model validation rejects bad
vectors and the offline defense evaluation aborts on feature/scoring errors.

## Exact 14-feature order and formulas

Let `n` be retained sample count, `m=n-1`, `dt_i=t_(i+1)-t_i`,
`dseq_i=seq_(i+1)-seq_i`, and `epsilon=min_time_gap_s`.

| Position | Feature | Definition |
|---|---|---|
| 1 | `throttle_change_mean_per_s` | Mean of `abs(fwd_(i+1)-fwd_i) / max(dt_i, epsilon)` |
| 2 | `throttle_change_max_per_s` | Maximum of the same forward-axis rates |
| 3 | `steering_change_mean_per_s` | Mean of `abs(turn_(i+1)-turn_i) / max(dt_i, epsilon)` |
| 4 | `steering_change_max_per_s` | Maximum of the same turn-axis rates |
| 5 | `steering_direction_flips` | Sign changes among turn samples outside the deadband; neutral samples omitted |
| 6 | `time_gap_mean_s` | Mean of raw `dt_i` |
| 7 | `time_gap_variance_s2` | Population variance of raw `dt_i` |
| 8 | `command_rate_hz` | `m / max(sum(dt_i), epsilon)` |
| 9 | `sequence_step_mean` | Mean of signed `dseq_i` |
| 10 | `sequence_step_min` | Minimum signed sequence step |
| 11 | `sequence_step_max` | Maximum signed sequence step |
| 12 | `sequence_nonunit_fraction` | Fraction of transitions with `dseq_i != 1` |
| 13 | `arm_zero_fraction` | Count of samples with `arm=0`, divided by `n` |
| 14 | `stop_fraction` | Count of samples with `stop=1`, divided by `n` |

The vector excludes absolute timestamps, absolute sequence numbers, labels,
session IDs, phase names, and sample count. Sequence steps are raw signed
differences with no inferred rollover. STOP and disarm transitions are measured;
their abrupt zeroing can influence model features even though safety commands
bypass combined alerts.

## Shared configuration defaults

`GuardConfig` is immutable. Use `dataclasses.replace` to construct a changed
configuration, and use the saved detector's configuration when scoring.

| Field | Default | Meaning |
|---|---:|---|
| `sample_rate_hz` | 20 | Base normal sample rate |
| `timing_jitter_std_s` | 0.004 | Gaussian gap jitter standard deviation |
| `timing_jitter_limit_fraction` | 0.4 | Maximum jitter as a fraction of nominal sample period |
| `throttle_slew_per_s` | 0.65 | Simulated normal forward-axis slew |
| `steering_slew_per_s` | 1.2 | Simulated normal turn-axis slew |
| `joystick_noise_std` | 0.015 | Hand-noise standard deviation |
| `noise_smoothing` | 0.25 | Noise smoothing coefficient |
| `segment_duration_jitter_fraction` | 0.2 | Phase-duration variation |
| `window_seconds` | 1.0 | Inclusive feature window and initial warmup duration |
| `steering_deadband` | 0.05 | Neutral band excluded from steering sign flips |
| `min_time_gap_s` | 0.000001 | Positive floor for rate denominators only |
| `max_window_frames` | 10000 | Explicit feature-buffer capacity |

Rates, slew limits, window length and minimum gap must be finite and positive.
Jitter standard deviation, joystick noise and deadband must be finite and
nonnegative. The three fraction/coefficient fields must lie in `[0,1)`.
Window capacity must be an integer of at least two. These simulation limits
are distinct from the experimental rejection thresholds in `RuleConfig`.
