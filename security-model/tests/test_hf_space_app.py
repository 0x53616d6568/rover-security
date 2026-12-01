"""Optional UI checks; install requirements-space.txt to run them."""

import csv
import os
from pathlib import Path
from types import SimpleNamespace

os.environ.setdefault("GRADIO_ANALYTICS_ENABLED", "False")

import numpy as np
import pytest

gr = pytest.importorskip("gradio")
from hf_space import app
from rover_guard.config import GuardConfig


def test_gradio_app_http_config_and_warmup_download(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    model = SimpleNamespace(config=GuardConfig(), threshold=.5, score=lambda windows: np.full(len(windows), .9))
    monkeypatch.setattr(app, "load_detector", lambda: model)
    monkeypatch.setenv("GRADIO_TEMP_DIR", str(tmp_path / "cache"))
    source = tmp_path / "raw.csv"
    with source.open("w", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["timestamp_s", "frame"])
        writer.writerow([0, "CMD,1,0,1,0,0,0"])
    summary, preview, chart, download = app.score_file(source)
    assert summary["unscored_rows"] == 1 and len(preview) == 1 and chart.empty
    assert list(chart.columns) == ["row", "score", "threshold"]
    assert Path(download).is_file()
    demo = app.create_app()
    with TestClient(demo.app) as client:
        response = client.get("/config")
        assert response.status_code == 200
        assert response.json()["title"] == "RoverX Command Anomaly Lab"
    assert "analyze_csv" in [fn.api_name for fn in demo.fns.values()]


def test_missing_file_is_actionable_error():
    with pytest.raises(gr.Error, match="Choose a CSV"):
        app.score_file(None)


def test_space_bundle_hashes_and_publisher_auth_boundary(tmp_path, monkeypatch):
    import hashlib
    import json
    from tools.prepare_hf_space import prepare
    from tools import publish_hf_space
    from rover_guard.experiment import extract_session
    from rover_guard.model import fit_detector
    from sim.simulate_driving import simulate_driving
    detector = fit_detector([extract_session(simulate_driving(3, seed=1))],
                            [extract_session(simulate_driving(3, seed=101))], n_estimators=4)
    source = tmp_path / "source.joblib"
    detector.save(source)
    bundle = tmp_path / "space"
    model_manifest = prepare(source, bundle)
    assert model_manifest["sha256"] == hashlib.sha256(source.read_bytes()).hexdigest()
    hashes = json.loads((bundle / "bundle_manifest.json").read_text())
    assert all(hashlib.sha256((bundle / name).read_bytes()).hexdigest() == value
               for name, value in hashes.items())
    assert (bundle / "app.py").is_file() and bundle.with_suffix(".zip").is_file()
    monkeypatch.setattr(publish_hf_space, "get_token", lambda: None)
    with pytest.raises(ValueError, match="login required"):
        publish_hf_space.publish("test/roverx", bundle)
    (bundle / "unexpected.env").write_text("not a secret")
    with pytest.raises(ValueError, match="Unexpected"):
        publish_hf_space.publish("test/roverx", bundle)
