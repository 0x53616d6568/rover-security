# Verified simulated results

Documented on 2026-11-30 from the existing full local reports, not from new model
training. Both runs use 60-second sessions. No real-driver or rover-hardware
performance is established by these numbers.

## Evidence and environment

| Item | Value |
|---|---|
| Python | 3.11.9 |
| scikit-learn | 1.9.1 |
| NumPy | 2.4.6 |
| SciPy | 1.17.1 |
| joblib | 1.6.0 |
| Forest seed / trees | 7 / 200 |
| Normal calibration target | 1% |
| Frozen threshold | 0.6118652579349956 |
| Normal fitting / calibration windows | 9,437 / 4,722 |
| Observed calibration flag fraction | Approximately 0.99534% |
| Automated suite | 82 passing tests as last verified |

The [versioned JSON snapshot](results/verified-results.json) records exact
aggregate counts, configuration, fitting metadata, per-session first-flag
latencies, dependency versions and source hashes. Its sources are the local
[baseline report](../runs/baseline-seed7/report.json) and
[defense report](../runs/defense-seed7/report.json). Those run directories are
ignored by Git and may be absent in another checkout; the summary snapshot is
intended to remain with the documentation.

The baseline generated 28 sessions with 53,404 raw commands and 52,840 feature
windows across fitting, calibration and testing. The defense comparison generated
18 fresh test sessions with 39,784 commands, 39,448 scored windows, and 4,035
decoded safety-bypass commands. It reused the fixed model and threshold.

## Baseline: model-only, feature-window metrics

The baseline evaluates only emitted held-out windows. These raw model flags do
not apply the defense experiment's STOP/disarm suppression.

| Held-out scenario | Normal window FPR | Injection-window recall |
|---|---:|---:|
| Normal driving | 0.91% | N/A |
| Periodic normal driving | 0.59% | N/A |
| Throttle reversal | 0.00% before onset | 49.61% |
| Steering flutter | 0.00% before onset | 5.18% |
| Flood | 0.00% before onset | 67.97% |
| Replay | 0.00% before onset | 3.73% |
| Sequence jump | 0.00% before onset | 0.00% |

The model alone misses most replay, sequence-jump and steering-flutter labels.
This motivated explicit rules, not retuning the same model against these attacks.

## Defense: fresh sessions, all-command recall

Each command is counted, including initial warmup and injection-period safety
commands. Decoded STOP/disarm bypass all effective flags. No scores are invented
for warmup commands.

| Attack | Model recall | Rules recall | Combined recall |
|---|---:|---:|---:|
| Throttle reversal | 47.93% | 45.75% | 69.21% |
| Steering flutter | 5.59% | 45.75% | 48.57% |
| Flood | 58.51% | 90.21% | 90.52% |
| Replay | 2.46% | 94.86% | 94.86% |
| Sequence jump | 0.05% | 90.54% | 90.54% |

| Normal control | Commands | Model false positives | Rules false positives | Combined FPR |
|---|---:|---:|---:|---:|
| Original normal template | 4,802 | 1 | 0 | 0.02% |
| Periodic normal template | 2,402 | 0 | 0 | 0.00% |
| Phone-style normal | 802 | 131 | 10 | **16.33%** |

The ten phone-style rule flags are included in the 131 model flags in this run;
the union is not the sum. Rules alone flag 1.25% of all phone-style commands.
The phone-style false-positive rate reveals a substantial distribution mismatch
with training, even though the original template's false positives are low.

The change from baseline normal FPR 0.91% to defense 0.02% is not evidence of a
retrained-model improvement. These runs use different seeds, different units,
warmup handling and safety suppression. Compare the three methods within the
same defense table, not across mismatched denominators.

## Defense: motion-only metrics

These exclude decoded STOP/disarm commands, but still include any motion warmup
commands. This avoids counting intentional safety bypass as an attack miss.

| Attack | Model recall | Rules recall | Combined recall |
|---|---:|---:|---:|
| Throttle reversal | 52.94% | 50.53% | 76.44% |
| Steering flutter | 6.18% | 50.53% | 53.64% |
| Flood | 64.57% | 99.55% | 99.90% |
| Replay | 2.59% | 100.00% | 100.00% |
| Sequence jump | 0.05% | 100.00% | 100.00% |

On the phone-style control, motion-only FPR is 18.66% for model/combined and
1.42% for rules. Those higher percentages use 702 motion commands rather than
802 total commands. They are not additional flagged observations.

## First-alert timing

Across attack seeds 501 and 502, combined first-alert delays from configured
onset were approximately:

| Scenario | Simulated delay range |
|---|---:|
| Throttle reversal | 9.70-15.68 ms |
| Steering flutter | 9.70-15.68 ms |
| Flood | 55.90-59.28 ms |
| Replay | 9.70-15.68 ms |
| Sequence jump | 9.70-15.68 ms |

These values include when the next simulated arrival occurred. They are not CPU
benchmarks, end-to-end hardware latency, or motor-stop measurements. Low first
alert latency does not mean high recall: the alternating-axis scenarios still
contain many unflagged commands.

## Known explanations and limits

The fitted baseline reports these constant training features:

```text
steering_direction_flips
sequence_step_mean
sequence_step_min
sequence_step_max
sequence_nonunit_fraction
```

There is no training variation for a tree to split on those features. The
simulator's left/right phases are separated by enough time that its one-second
normal windows contain no steering sign flips. Normal sequences always advance
by one. This explains an important class of blind spots without claiming it is
the only cause of every miss.

The rule slew reference is the last passing command. Repeating an alternating
value can sometimes match that reference and avoid another slew flag. There is
no strike latch; later observations are not automatically marked malicious after
an earlier flag. Replay and persistent sequence offsets are caught much more
consistently by the high-water state.

None of these runs establish human driving coverage, transport realism, attack
attribution, motor safety, production security, or real-time performance. The
current evidence supports offline development only. Phone-style false alarms
and missed axis attacks remain unresolved. See [next steps](next-steps.md).
