"""Offline rule invariants and fixed-model comparison checks."""

import csv
from dataclasses import replace
import hashlib
import json
import math
from types import SimpleNamespace

import numpy as np
import pytest

from rover_guard.config import GuardConfig
from rover_guard.defense_experiment import evaluate_defense, frame_metrics, run_defense_experiment
from rover_guard.experiment import extract_session
from rover_guard.features import CommandFrame
from rover_guard.model import AnomalyDetector, fit_detector
from rover_guard.rules import RuleConfig, RuleMonitor
from sim.simulate_driving import simulate_driving
from sim.simulate_phone_control import simulate_phone_control


def frame(timestamp, seq, fwd=0.0, turn=0.0, arm=1, stop=0, ver=1):
    return CommandFrame(timestamp, ver, seq, arm, fwd, turn, stop)


def row(timestamp, wire, active=0):
    return dict(dataset="SIMULATED_ATTACK", session_id="held-out", timestamp_s=timestamp,
                frame=wire, attack_active=active)


@pytest.mark.parametrize("changes", [
    {"expected_version": 0}, {"max_sequence_step": 0}, {"max_sequence_step": 2**32},
    {"max_frames_per_window": True}, {"rate_window_s": 0},
    {"max_throttle_slew_per_s": math.nan}, {"max_steering_slew_per_s": -1},
    {"axis_tolerance": math.inf}, {"axis_tolerance": -1},
])
def test_rule_configuration_rejects_invalid_limits(changes):
    with pytest.raises(ValueError):
        replace(RuleConfig(), **changes)


def test_normal_simulation_has_no_rule_flags():
    monitor = RuleMonitor()
    for r in simulate_driving(60, seed=401):
        assert not monitor.observe_wire(r["timestamp_s"], r["frame"]).flagged


def test_replays_and_jumps_cannot_rebase_sequence_state():
    monitor = RuleMonitor()
    assert not monitor.observe(frame(0, 100)).flagged
    assert monitor.observe(frame(.1, 100)).reasons == ("sequence_replay",)
    assert monitor.observe(frame(.2, 99)).reasons == ("sequence_replay",)
    assert monitor.observe(frame(.3, 1_000_101)).reasons == ("sequence_jump",)
    assert monitor.sequence_high_water == 100
    assert monitor.observe(frame(.4, 1_000_102)).reasons == ("sequence_jump",)
    assert not monitor.observe(frame(.5, 101)).flagged
    assert not monitor.observe(frame(.6, 1101)).flagged  # Inclusive step limit.
    assert monitor.sequence_high_water == 1101


@pytest.mark.parametrize("arm,stop", [(1, 1), (0, 0), (0, 1)])
def test_safety_bypass_survives_flood_replay_bad_version_and_axes(arm, stop):
    monitor = RuleMonitor(replace(RuleConfig(), max_frames_per_window=2))
    monitor.observe(frame(0, 10, .5, .5))
    monitor.observe(frame(.01, 10))
    result = monitor.observe(frame(.02, 0, 9, -9, arm=arm, stop=stop, ver=99))
    assert result.safety_bypass and not result.flagged
    assert result.effective_axes == (0, 0)
    assert monitor.sequence_high_water == 10
    assert "rate_limit" in monitor.observe(frame(.03, 11)).reasons
    assert not monitor.observe(frame(2, 12)).flagged


def test_stop_does_not_authorize_a_sequence_jump_or_reset_replay_history():
    monitor = RuleMonitor()
    monitor.observe(frame(0, 5))
    assert monitor.observe(frame(.1, 1_000_005, stop=1)).safety_bypass
    assert monitor.sequence_high_water == 5
    assert "sequence_jump" in monitor.observe(frame(.2, 1_000_006)).reasons
    assert monitor.observe(frame(.3, 4, stop=1)).safety_bypass
    assert "sequence_replay" in monitor.observe(frame(.4, 4)).reasons
    assert not monitor.observe(frame(.5, 6)).flagged


def test_sequence_rollover_requires_explicit_trusted_reset():
    monitor = RuleMonitor()
    monitor.observe(frame(10, 0xFFFFFFFF))
    assert "sequence_replay" in monitor.observe(frame(11, 0)).reasons
    monitor.reset()
    assert monitor.sequence_high_water is None
    assert not monitor.observe(frame(0, 0)).flagged


def test_slew_uses_last_passing_axes_with_rounding_tolerance():
    monitor = RuleMonitor()
    monitor.observe(frame(0, 0))
    assert not monitor.observe(frame(.1, 1, .3, .4)).flagged
    result = monitor.observe(frame(.2, 2, .600003, .800003))
    assert result.reasons == ("throttle_slew", "steering_slew")
    assert monitor.sequence_high_water == 2
    assert result.effective_axes is None
    # Rejected axes do not become the reference; bounded sequence state does advance.
    assert not monitor.observe(frame(.3, 3, .3, .4)).flagged
    assert monitor.observe(frame(.3, 4, .4)).flagged  # Changed axes at equal arrival time.


def test_invalid_version_and_axes_do_not_poison_sequence_or_motion_state():
    monitor = RuleMonitor()
    monitor.observe(frame(0, 10))
    assert "version" in monitor.observe(frame(.1, 11, ver=99)).reasons
    assert "axis_range" in monitor.observe(frame(.2, 12, fwd=9)).reasons
    assert monitor.sequence_high_water == 10
    assert not monitor.observe(frame(.3, 11)).flagged


def test_rate_window_includes_boundary_counts_rejections_and_recovers():
    monitor = RuleMonitor(replace(RuleConfig(), max_frames_per_window=3))
    for t, seq in ((0, 0), (.2, 1), (.4, 2)):
        assert not monitor.observe(frame(t, seq)).flagged
    assert monitor.observe(frame(1, 3)).reasons == ("rate_limit",)  # t=0 is included.
    assert monitor.observe(frame(1.01, 4)).reasons == ("rate_limit",)
    assert not monitor.observe(frame(2.1, 5)).flagged
    # Bounded memory still detects a sustained burst, including rejected frames.
    for seq in range(6, 1006):
        result = monitor.observe(frame(2.1, seq))
    assert "rate_limit" in result.reasons
    assert len(monitor._arrivals) <= 4


def test_malformed_frames_count_toward_flood_without_poisoning_sequence():
    monitor = RuleMonitor(replace(RuleConfig(), max_frames_per_window=2))
    monitor.observe(frame(0, 10))
    assert monitor.observe_wire(.1, "BAD").reasons == ("malformed_frame",)
    assert monitor.observe_wire(.2, "CMD,1,11,1,nan,0,0").reasons == ("malformed_frame", "rate_limit")
    assert monitor.sequence_high_water == 10
    assert not monitor.observe(frame(2, 11)).flagged


@pytest.mark.parametrize("timestamp", [.5, -1, math.inf, math.nan])
def test_bad_receiver_time_raises_without_consuming_a_frame(timestamp):
    monitor = RuleMonitor(replace(RuleConfig(), max_frames_per_window=2))
    monitor.observe(frame(1, 5))
    with pytest.raises(ValueError):
        monitor.observe_wire(timestamp, "CMD,1,999,1,0,0,0")
    assert monitor.sequence_high_water == 5
    assert not monitor.observe(frame(1.1, 6)).flagged


def test_phone_control_is_reproducible_quantized_and_has_intent_steps():
    rows = list(simulate_phone_control(60))
    assert rows == list(simulate_phone_control(60))
    assert rows != list(simulate_phone_control(60, seed=476))
    assert 395 <= len(rows) <= 405
    assert all(b["timestamp_s"] - a["timestamp_s"] == pytest.approx(.15) for a, b in zip(rows, rows[1:]))
    assert any(abs(b["fwd"] - a["fwd"]) > 3 * .15 for a, b in zip(rows, rows[1:]))
    for r in rows:
        assert r["dataset"] == "SIMULATED_NORMAL"
        parsed = CommandFrame.from_wire(r["timestamp_s"], r["frame"])
        assert (parsed.fwd, parsed.turn) == (r["fwd"], r["turn"])
        assert r["fwd"] == round(r["fwd"], 3) and r["turn"] == round(r["turn"], 3)
        if not r["arm"] or r["stop"]:
            assert r["fwd"] == r["turn"] == 0


@pytest.fixture
def always_flag_model():
    return SimpleNamespace(config=GuardConfig(), threshold=.5,
                           metadata=dict(training_sessions=["training"], calibration_sessions=["calibration"]),
                           score=lambda windows: np.full(len(windows), .9))


def test_combined_flags_preserve_safety_bypass_even_when_model_flags(always_flag_model):
    rows = [row(0, "CMD,1,10,1,0,0,0"), row(1, "CMD,1,11,1,0,0,0"),
            row(1.1, "CMD,99,1,1,9,-9,1", 1), row(1.2, "CMD,1,999999,0,9,-9,0", 1)]
    predictions = evaluate_defense(always_flag_model, rows)
    assert not predictions[0]["model_scored"] and not predictions[0]["combined_flagged"]
    assert predictions[1]["model_flagged"] and predictions[1]["combined_flagged"]
    for prediction in predictions[2:]:
        assert prediction["model_raw_flagged"] and prediction["safety_bypass"]
        assert not prediction["model_flagged"] and not prediction["rules_flagged"]
        assert not prediction["combined_flagged"]


def test_rules_work_during_warmup_and_malformed_inputs_are_visible(always_flag_model):
    predictions = evaluate_defense(always_flag_model, [row(0, "CMD,1,10,1,0,0,0"),
                                   row(.01, "CMD,1,999999,1,0,0,0", 1), row(.02, "BAD", 1)])
    assert predictions[1]["combined_flagged"] and not predictions[1]["model_scored"]
    assert predictions[2]["rule_reasons"] == "malformed_frame"
    assert predictions[2]["combined_flagged"] and not predictions[2]["model_scored"]


def test_raw_rejected_frames_still_enter_model_features(always_flag_model):
    seen = []
    def capture(windows):
        seen.extend(windows)
        return np.zeros(len(windows))
    always_flag_model.score = capture
    evaluate_defense(always_flag_model, [row(0, "CMD,1,10,1,0,0,0"),
                     row(.5, "CMD,1,999999,1,0,0,0", 1), row(1, "CMD,1,11,1,0,0,0")])
    assert len(seen) == 1 and seen[0].sample_count == 3
    assert seen[0].values["sequence_nonunit_fraction"] == 1


def test_defense_evaluation_rejects_split_leakage_and_bad_labels(always_flag_model):
    examples = [[], [{**row(0, "BAD"), "session_id": "training"}],
                [{**row(0, "BAD"), "dataset": "REAL"}],
                [{**row(0, "BAD"), "attack_active": ""}],
                [{**row(0, "BAD", 1), "dataset": "SIMULATED_NORMAL"}],
                [row(0, "BAD"), {**row(1, "BAD"), "session_id": "other"}]]
    for rows in examples:
        with pytest.raises(ValueError):
            evaluate_defense(always_flag_model, rows)


def test_frame_metric_denominators_and_latency():
    rows = [dict(timestamp_s=1, attack_active=0, rules_flagged=1),
            dict(timestamp_s=5, attack_active=1, rules_flagged=0),
            dict(timestamp_s=5.1, attack_active=1, rules_flagged=1)]
    metrics = frame_metrics(rows, "rules", 5)
    assert metrics["frames"] == 3 and metrics["true_positive"] == 1
    assert metrics["false_positive"] == metrics["false_negative"] == 1
    assert metrics["normal_false_positive_fraction"] == 1
    assert metrics["attack_frame_recall"] == .5
    assert metrics["first_attack_flag_latency_s"] == pytest.approx(.1)


def test_complete_fixed_model_comparison_and_replay(tmp_path):
    source = tmp_path / "baseline.joblib"
    detector = fit_detector([extract_session(simulate_driving(8, seed=1))],
                            [extract_session(simulate_driving(8, seed=101))], n_estimators=8)
    detector.save(source)
    original = source.read_bytes()
    output = tmp_path / "comparison"
    report = run_defense_experiment(source, output, duration_s=8)
    assert json.loads((output / "report.json").read_text()) == report
    assert source.read_bytes() == original
    assert report["source_model_sha256"] == hashlib.sha256(original).hexdigest()
    assert AnomalyDetector.load(output / "model.joblib").metadata == detector.metadata
    assert report["rule_config"] == vars(RuleConfig())
    assert len(report["sessions"]) == 18
    assert {s["seed"] for s in report["sessions"]}.isdisjoint({1, 101, 201, 251, 301, 302})
    with (output / "scores.csv").open(newline="", encoding="utf-8") as handle:
        predictions = list(csv.DictReader(handle))
    assert len(predictions) == sum(s["frames"] for s in report["sessions"])
    for p in predictions:
        assert int(p["combined_flagged"]) == (int(p["rules_flagged"]) | int(p["model_flagged"]))
        if int(p["safety_bypass"]):
            assert not int(p["combined_flagged"])
    chosen = report["sessions"][0]
    with (output / chosen["raw_csv"]).open(newline="", encoding="utf-8") as handle:
        replay = evaluate_defense(detector, csv.DictReader(handle))
    saved = [p for p in predictions if p["session_id"] == chosen["session_id"]]
    assert [r["combined_flagged"] for r in replay] == [int(p["combined_flagged"]) for p in saved]
    assert report["evaluation"]["normal"]["rules"]["false_positive"] == 0
    assert report["evaluation"]["sequence_jump"]["rules"]["true_positive"] > 0
    with pytest.raises(FileExistsError):
        run_defense_experiment(source, output, duration_s=8)
