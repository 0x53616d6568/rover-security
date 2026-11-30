"""Verify split isolation, score semantics, persistence, and offline evaluation."""

from dataclasses import replace
import csv
import json
import math

import joblib
import numpy as np
import pytest

from rover_guard.experiment import evaluate_session, extract_session, run_experiment
from rover_guard.features import CommandFrame, FEATURE_NAMES
from rover_guard.model import AnomalyDetector, fit_detector
from sim.simulate_attacks import ATTACK_KINDS, simulate_attack
from sim.simulate_driving import simulate_driving


@pytest.fixture(scope="module")
def sessions():
    return [extract_session(simulate_driving(8, seed=s)) for s in (1, 101, 201)]


@pytest.fixture(scope="module")
def detector(sessions):
    return fit_detector(sessions[:1], sessions[1:2], n_estimators=32)


@pytest.mark.parametrize("kind", ATTACK_KINDS)
def test_attacks_reproduce_and_preserve_payload_provenance(kind):
    rows = list(simulate_attack(kind, 8))
    assert rows == list(simulate_attack(kind, 8))
    assert all(r["dataset"] == "SIMULATED_ATTACK" for r in rows)
    assert all(r["attack_active"] == int(r["timestamp_s"] >= 5) for r in rows)
    assert all(a["timestamp_s"] < b["timestamp_s"] for a, b in zip(rows, rows[1:]))
    for row in rows:
        parsed = CommandFrame.from_wire(row["timestamp_s"], row["frame"])
        assert (parsed.seq, parsed.fwd, parsed.turn) == (row["seq"], row["fwd"], row["turn"])
    normal = list(simulate_driving(8, seed=301))
    assert [r["frame"] for r in rows if not r["attack_active"]] == [
        r["frame"] for r in normal if r["timestamp_s"] < 5]
    assert all(not r["stop"] or r["fwd"] == r["turn"] == 0 for r in rows)


def test_injections_have_the_intended_signal():
    for kind, axis in (("throttle_reversal", "fwd"), ("steering_flutter", "turn")):
        active = [r for r in simulate_attack(kind, 8) if r["attack_active"] and not r["stop"]]
        assert {r[axis] for r in active} == {-1, 1}
        assert all(a[axis] == -b[axis] for a, b in zip(active, active[1:]))
    normal = list(simulate_driving(8, seed=301))
    flood = list(simulate_attack("flood", 8))
    assert len(flood) > len(normal) * 3
    assert [r["seq"] for r in flood] == list(range(len(flood)))
    jumped = list(simulate_attack("sequence_jump", 8))
    assert all(b["seq"] - a["seq"] == (1_000_001 if not a["attack_active"] and b["attack_active"] else 1)
               for a, b in zip(jumped, jumped[1:]))
    replay = [r for r in simulate_attack("replay", 8) if r["attack_active"] and not r["stop"]]
    assert any(b["seq"] < a["seq"] for a, b in zip(replay, replay[1:]))


@pytest.mark.parametrize("changes", [dict(onset_s=0), dict(onset_s=8), dict(onset_s=math.nan), dict(kind="unknown")])
def test_bad_attack_scenarios_are_rejected(changes):
    with pytest.raises(ValueError):
        list(simulate_attack(**(dict(kind="replay", duration_s=8) | changes)))


def test_normal_only_training_calibration_and_disjoint_sessions(sessions):
    attack = extract_session(simulate_attack("replay", 8))
    with pytest.raises(ValueError, match="NORMAL"):
        fit_detector([attack], sessions[1:2])
    with pytest.raises(ValueError, match="NORMAL"):
        fit_detector(sessions[:1], [attack])
    with pytest.raises(ValueError, match="disjoint"):
        fit_detector(sessions[:1], sessions[:1])
    with pytest.raises(ValueError, match="unique"):
        fit_detector([sessions[0], sessions[0]], sessions[1:2])
    with pytest.raises(ValueError, match="nonempty"):
        fit_detector([], sessions[1:2])


def test_score_direction_calibration_and_reproducibility(detector, sessions):
    calibration_scores = detector.score(sessions[1].windows)
    assert detector.threshold == np.quantile(calibration_scores, .99, method="higher")
    assert np.mean(detector.flag(sessions[1].windows)) <= .01
    assert detector.score(sessions[2].windows) == pytest.approx(
        -detector.estimator.score_samples([w.as_vector() for w in sessions[2].windows]))
    again = fit_detector(sessions[:1], sessions[1:2], n_estimators=32)
    assert np.array_equal(again.score(sessions[2].windows), detector.score(sessions[2].windows))
    assert "sequence_nonunit_fraction" in detector.metadata["constant_training_features"]


@pytest.mark.parametrize("target", [-.01, 1, math.inf, math.nan])
def test_invalid_calibration_target(sessions, target):
    with pytest.raises(ValueError, match="target_fpr"):
        fit_detector(sessions[:1], sessions[1:2], target_fpr=target)


def test_threshold_ties_are_not_flagged(detector, sessions):
    score = detector.score(sessions[2].windows[:1])[0]
    tied = replace(detector, threshold=score)
    assert not tied.flag(sessions[2].windows[:1])[0]


def test_features_are_schema_checked_and_labels_do_not_enter_scoring(detector, sessions):
    original = sessions[2].windows[0]
    reversed_order = replace(original, values=dict(reversed(list(original.values.items()))))
    assert detector.score([original])[0] == detector.score([reversed_order])[0]
    for values in ({**original.values, "label": 1}, {**original.values, FEATURE_NAMES[0]: math.nan},
                   {**original.values, FEATURE_NAMES[0]: 1e100}):
        with pytest.raises(ValueError):
            detector.score([replace(original, values=values)])


def test_model_round_trip_and_incompatible_artifacts(tmp_path, detector, sessions):
    path = tmp_path / "model.joblib"
    detector.save(path)
    loaded = AnomalyDetector.load(path)
    assert np.array_equal(loaded.score(sessions[2].windows), detector.score(sessions[2].windows))
    assert loaded.config == detector.config and loaded.threshold == detector.threshold
    with pytest.raises(FileExistsError):
        detector.save(path)
    payload = joblib.load(path)
    payload["feature_names"] = tuple(reversed(FEATURE_NAMES))
    bad = tmp_path / "bad.joblib"
    joblib.dump(payload, bad)
    with pytest.raises(ValueError, match="schema"):
        AnomalyDetector.load(bad)
    payload["feature_names"] = FEATURE_NAMES
    payload["metadata"]["sklearn_version"] = "incompatible"
    joblib.dump(payload, bad)
    with pytest.raises(ValueError, match="same scikit-learn"):
        AnomalyDetector.load(bad)


def test_evaluation_counts_and_latency_are_hand_calculated(detector, sessions):
    session = extract_session(simulate_attack("throttle_reversal", 8))
    all_flagged = replace(detector, threshold=-1)
    metrics, rows = evaluate_session(all_flagged, session, 5)
    positives = sum(w.timestamp_s >= 5 for w in session.windows)
    assert metrics["true_positive"] == positives
    assert metrics["false_positive"] == len(session.windows) - positives
    assert metrics["false_negative"] == metrics["true_negative"] == 0
    assert metrics["first_attack_flag_latency_s"] == min(w.timestamp_s for w in session.windows if w.timestamp_s >= 5) - 5
    assert metrics["attack_window_recall"] == 1
    no_flags = replace(detector, threshold=2)
    metrics, _ = evaluate_session(no_flags, session, 5)
    assert metrics["first_attack_flag_latency_s"] is None
    assert metrics["false_negative"] == positives
    assert len(rows) == len(session.windows)
    for used in sessions[:2]:
        with pytest.raises(ValueError, match="disjoint"):
            evaluate_session(detector, used)
    with pytest.raises(ValueError, match="onset"):
        evaluate_session(detector, session)
    with pytest.raises(ValueError, match="Normal"):
        evaluate_session(detector, sessions[2], 5)


def test_complete_run_records_independent_splits_scores_and_no_overwrites(tmp_path):
    output = tmp_path / "run"
    report = run_experiment(output, duration_s=8, n_estimators=16)
    assert json.loads((output / "report.json").read_text()) == report
    assert AnomalyDetector.load(output / "model.joblib").threshold == report["threshold"]
    manifests = report["sessions"]
    assert len({s["session_id"] for s in manifests}) == len(manifests) == 28
    assert all(s["dataset"] == "SIMULATED_NORMAL" for s in manifests if s["split"] in ("training", "calibration"))
    assert {s["seed"] for s in manifests if s["split"] == "training"}.isdisjoint(
        s["seed"] for s in manifests if s["split"] != "training")
    assert "periodic_normal" in report["evaluation"]
    assert all((output / s["raw_csv"]).exists() and (output / s["feature_csv"]).exists() for s in manifests)
    with (output / "scores.csv").open(newline="", encoding="utf-8") as handle:
        scores = list(csv.DictReader(handle))
    assert len(scores) == sum(m["windows"] for m in report["evaluation"].values())
    assert all(int(r["flagged"]) == int(float(r["anomaly_score"]) > report["threshold"]) for r in scores)
    assert report["provenance"] == "SIMULATED_ONLY"
    before = (output / "report.json").read_bytes()
    with pytest.raises(FileExistsError):
        run_experiment(output, duration_s=8)
    assert (output / "report.json").read_bytes() == before
