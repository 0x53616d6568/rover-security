# Offline rules, state, and future integration

Implementation: [`rules.py`](../rover_guard/rules.py) and
[`defense_experiment.py`](../rover_guard/defense_experiment.py).

## Rule defaults and reason codes

`RuleConfig` is frozen. Its rates are normalized joystick-axis units per second,
not metres per second squared, angular velocity, or validated hardware limits.

| Configuration | Default | Reason when violated |
|---|---:|---|
| `expected_version` | 1 | `version` |
| Axis range (fixed in code) | `[-1,1]` for each axis | `axis_range` |
| Sequence ordering | Strictly advancing | `sequence_replay` for duplicate/backstep |
| `max_sequence_step` | 1000 inclusive | `sequence_jump` above the bound |
| `rate_window_s` | 1.0 | Defines inclusive arrival-count interval |
| `max_frames_per_window` | 60 inclusive | `rate_limit` on arrival 61 or later in the interval |
| `max_throttle_slew_per_s` | 3.0 | `throttle_slew` |
| `max_steering_slew_per_s` | 4.0 | `steering_slew` |
| `axis_tolerance` | 0.000002 | Added to each permitted axis delta to tolerate serialization rounding |
| Wire decoding | Must succeed | `malformed_frame` |

Version, step limit and frame limit must be positive integers. Sequence step
limit must fit uint32. Time window and slew limits must be finite and positive;
axis tolerance must be finite and nonnegative. These are experimental policy
choices, not attack-trained parameters or approved deployment limits.

## State and update order

The monitor retains an arrival buffer, last arrival timestamp, sequence high-water
mark, and last rule-passing motion tuple `(timestamp, forward, turn)`.

1. Validate receiver time. Negative, nonfinite or decreasing timestamps raise
   before consuming the arrival. Equal timestamps are allowed.
2. Expire arrivals strictly older than `current_time - rate_window_s`, then count
   the new arrival. Malformed and previously rejected traffic counts too.
3. Decode the wire command. A malformed payload yields a rule observation and
   cannot update sequence or motion state. Overload may add a second reason.
4. Calculate the candidate sequence reason against the existing high-water mark.
5. If the decoded frame is STOP or disarmed, take the safety bypass below.
6. For motion commands, collect all applicable version, range, sequence, rate
   and slew reasons. More than one can apply to a command.
7. Advance sequence state only if version and axes are valid and the sequence
   step is acceptable. This still happens on rate/slew rejection; a rejected
   sequence jump or replay never advances it.
8. Update motion state only if there are no reasons. Otherwise preserve the last
   rule-passing axes/time.

The arrival buffer stores only the most recent `max_frames_per_window + 1`
timestamps: that is enough to decide overload, while memory remains bounded.
It is not a full traffic histogram. This differs deliberately from the feature
extractor, which raises at its capacity rather than truncate statistics.

The first suitable motion frame establishes sequence/axis state. There is no
authenticated initial sequence anchor. No automatic rollover is accepted;
`4294967295 -> 0` is a backstep until a trusted reset. A large jump can continue
to be flagged until legitimate sequence history recovers or a trusted new
session is established. Rejected frames must not trigger an automatic reset.

## Slew state example

With forward limit 3 units/s, a change from 0 to 0.3 over 0.1 s passes, subject
to the small axis tolerance. A subsequent excessive change is flagged and does
not replace the passing motion reference. Later comparisons span the elapsed
time since that passing reference, allowing recovery after sufficient time.

This policy can miss repeated malicious values that match previously passing
axes and can flag legitimate abrupt joystick steps. The synthetic alternating
attacks demonstrate that limitation. The rules describe a hypothetical filter;
the experiment does not simulate actual motor response to allowed/rejected rows.

## STOP and disarm contract

For a successfully decoded command, either `stop=1` or `arm=0`:

- Returns an observation with `safety_bypass=True`, no rule reasons, and
  `effective_axes=(0,0)` regardless of unusual finite axes, stale/jumped sequence,
  overload, slew, or unexpected version.
- Resets motion reference to normalized zero at the safety command's arrival.
- Advances sequence high-water only for an expected version and acceptable
  sequence step. It does not authorize a huge jump or erase replay history.
- Still counts toward the arrival-rate window; subsequent motion can remain
  rate-limited.

Malformed payloads cannot enter this branch because their flags are not reliably
decoded. The monitor requires valid receiver time. This policy is not proof of
STOP handling in existing firmware or a future gateway.

`effective_axes` describes hypothetical safe meaning only. No corrected payload
is transmitted and no motor is controlled. `RuleObservation.flagged` means that
its reasons tuple is nonempty, not that any command was dropped.

## Model and rule combination

```text
raw_model_flag = score_available and score > frozen_threshold
model_flag     = raw_model_flag and not safety_bypass
combined_flag  = rule_flag or model_flag
```

The monitor already suppresses rule flags for decoded safety commands, so the
combined flag is always false for them. Their raw model scores remain visible.
Rules operate before model warmup completes. Missing warmup scores are explicitly
marked unscored, not replaced by a fictitious low anomaly score.

All successfully decoded raw commands enter feature measurement, including rule
rejections and STOP/disarm. Filtering them before feature extraction would change
the measured distribution and hide the traffic under investigation. Malformed
commands are recorded as rule events and omitted from numeric features. Feature
capacity or scoring errors abort the offline evaluation rather than appear as
normal predictions.

## Integration boundary

The current code has no transport, authentication, strike escalation, quarantine,
watchdog, actuator interface, or broker migration. The package name `rover_guard`
does not imply those components exist. The feature/model and rule APIs are usable
for offline replay; they are not a completed safety-critical control path.

Before live shadow integration, establish the receiver arrival clock, authenticated
session boundary, sequence-reset policy, error behavior, CPU/memory budget,
telemetry retention and independent STOP path. Preserve legitimate safety intent
without forwarding abnormal raw axes. Measure latency and failure handling on the
actual transport. Do not automatically convert a model flag into an unsafe action
such as withholding the latest safe stop.

Before enforcement, address the measured phone-style false alarms, validate rules
against actual legitimate input, use a fresh independent test set, and verify the
full hardware stop path separately. The existing firmware's sequence-before-STOP
ordering is a known integration difference; no firmware fix is part of the current
model work. See [architecture](architecture.md) and [next steps](next-steps.md).
