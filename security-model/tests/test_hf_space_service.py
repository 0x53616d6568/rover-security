"""CSV inference must preserve fixed-model scores, boundaries, and safety intent."""

import csv
from dataclasses import replace
import io
from types import SimpleNamespace

import numpy as np
import pytest

from hf_space import service
from rover_guard.config import GuardConfig
from rover_guard.experiment import extract_session
from rover_guard.features import FEATURE_NAMES
from rover_guard.model import fit_detector
from sim.simulate_driving import simulate_driving


def write_csv(tmp_path, fields, rows, name="input.csv"):
    path = tmp_path / name
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)
    return path


@pytest.fixture
def flagged_model():
    return SimpleNamespace(config=GuardConfig(), threshold=.5,
                           score=lambda windows: np.full(len(windows), .9))


def test_feature_matrix_exact_score_and_stable_order(tmp_path):
    training = extract_session(simulate_driving(5, seed=1))
    calibration = extract_session(simulate_driving(5, seed=101))
    detector = fit_detector([training], [calibration], n_estimators=8)
    session = extract_session(simulate_driving(5, seed=201))
    fields = list(reversed(FEATURE_NAMES))
    source = write_csv(tmp_path, fields, [w.values for w in session.windows])
    summary, records = service.analyze_csv(source, detector)
    assert [r["model_score"] for r in records] == pytest.approx(detector.score(session.windows))
    assert summary["input_type"] == "features: model only"
    assert summary["combined_alerts"] is None
    assert all(r["safety_bypass"] is None and r["rules_flagged"] is None for r in records)
    assert all(r["timestamp_s"] == "" for r in records)


def test_raw_model_warmup_and_safety_bypass(tmp_path, flagged_model):
    source = write_csv(tmp_path, ["timestamp_s", "frame"], [
        dict(timestamp_s=0, frame="CMD,1,10,1,0,0,0"),
        dict(timestamp_s=1, frame="CMD,1,11,1,0,0,0"),
        dict(timestamp_s=1.1, frame="CMD,99,0,1,9,-9,1"),
        dict(timestamp_s=1.2, frame="CMD,1,999999,0,9,-9,0"),
    ])
    summary, records = service.analyze_csv(source, flagged_model)
    assert not records[0]["model_scored"]
    assert records[1]["model_flagged"] and records[1]["combined_flagged"]
    for r in records[2:]:
        assert r["model_raw_flagged"] and r["safety_bypass"] and not r["combined_flagged"]
    assert summary["safety_bypass_rows"] == 2 and summary["unscored_rows"] == 1


def test_session_boundaries_reset_every_state(tmp_path, flagged_model):
    rows = [dict(session_id=s, dataset="REAL_RECORDING", timestamp_s=t,
                 frame=f"CMD,1,{seq},1,0,0,0")
            for s in ("first", "second") for t, seq in ((0, 0), (1, 1))]
    source = write_csv(tmp_path, list(rows[0]), rows)
    summary, records = service.analyze_csv(source, flagged_model)
    assert summary["sessions"] == 2 and summary["scored_windows"] == 2
    assert not records[0]["rules_flagged"] and not records[2]["rules_flagged"]
    assert records[0]["dataset"] == "REAL_RECORDING"  # No false simulated provenance.
    rows.append(rows[0])
    source = write_csv(tmp_path, list(rows[0]), rows)
    with pytest.raises(ValueError, match="contiguous"):
        service.analyze_csv(source, flagged_model)


@pytest.mark.parametrize("timestamp", ["nan", "inf", "-1"])
def test_invalid_receiver_time_is_rejected(tmp_path, flagged_model, timestamp):
    path = write_csv(tmp_path, ["timestamp_s", "frame"],
                     [dict(timestamp_s=timestamp, frame="CMD,1,0,1,0,0,0")])
    with pytest.raises(ValueError, match="finite and nonnegative"):
        service.analyze_csv(path, flagged_model)


def test_malformed_commands_are_visible_rule_events(tmp_path, flagged_model):
    source = write_csv(tmp_path, ["timestamp_s", "frame"], [dict(timestamp_s=0, frame="BAD")])
    summary, rows = service.analyze_csv(source, flagged_model)
    assert rows[0]["rule_reasons"] == "malformed_frame" and rows[0]["combined_flagged"]
    assert summary["scored_windows"] == 0


@pytest.mark.parametrize("text", ["", "a,b\n1,2\n", "frame,frame,timestamp_s\na,b,0\n",
                                   "timestamp_s,frame\n", "timestamp_s,frame\n0,BAD,extra\n"])
def test_empty_duplicate_incomplete_or_malformed_csv(tmp_path, flagged_model, text):
    source = tmp_path / "bad.csv"
    source.write_text(text)
    with pytest.raises(ValueError):
        service.analyze_csv(source, flagged_model)


def test_upload_row_byte_and_window_limits(tmp_path, flagged_model, monkeypatch):
    source = write_csv(tmp_path, ["timestamp_s", "frame"],
                       [dict(timestamp_s=0, frame=f"CMD,1,{i},1,0,0,0") for i in range(3)])
    monkeypatch.setattr(service, "MAX_ROWS", 2)
    with pytest.raises(ValueError, match="row limit"):
        service.analyze_csv(source, flagged_model)
    monkeypatch.setattr(service, "MAX_ROWS", 20)
    monkeypatch.setattr(service, "MAX_BYTES", 1)
    with pytest.raises(ValueError, match="upload limit"):
        service.analyze_csv(source, flagged_model)
    monkeypatch.setattr(service, "MAX_BYTES", 10000)
    monkeypatch.setattr(service, "MAX_WINDOW_FRAMES", 2)
    with pytest.raises(ValueError, match="capacity"):
        service.analyze_csv(source, flagged_model)


def test_feature_inputs_still_use_model_finite_checks(tmp_path):
    session = extract_session(simulate_driving(3))
    model = fit_detector([session], [replace(session, session_id="other")], n_estimators=4)
    values = dict(session.windows[0].values, **{FEATURE_NAMES[0]: "nan"})
    source = write_csv(tmp_path, FEATURE_NAMES, [values])
    with pytest.raises(ValueError, match="finite"):
        service.analyze_csv(source, model)


def test_download_preserves_numeric_values_and_escapes_formula_metadata():
    text = service.results_csv([dict(session_id="=1+2", model_score=.8, model_flagged=1)])
    row = next(csv.DictReader(io.StringIO(text)))
    assert row["session_id"] == "'=1+2" and float(row["model_score"]) == .8
