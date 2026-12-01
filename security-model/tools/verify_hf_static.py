"""Verify the browser forest and raw-command implementation against Python."""

import argparse
import csv
import json
from pathlib import Path
import subprocess
import sys

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from hf_space.service import analyze_csv
from rover_guard.features import FEATURE_NAMES, FeatureWindow
from rover_guard.model import AnomalyDetector


def run_js(bundle, data):
    script = ("const fs=require('fs');const e=require(process.argv[1]);"
              "const m=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));"
              "const x=JSON.parse(fs.readFileSync(0,'utf8'));"
              "const r=x.vectors?x.vectors.map(v=>e.score(m,v)):e.analyze(m,x.text);"
              "process.stdout.write(JSON.stringify(r));")
    result = subprocess.run(["node", "-e", script, str(bundle / "engine.js"), str(bundle / "model.json")],
                            input=json.dumps(data), text=True, capture_output=True, check=True)
    return json.loads(result.stdout)


def verify(bundle, model_path):
    bundle = Path(bundle).resolve()
    detector = AnomalyDetector.load(model_path)
    vectors = []
    for source in sorted((ROOT / "runs/baseline-seed7/features").glob("SIMULATED-seed-10[1-4].csv")):
        with source.open(newline="", encoding="utf-8") as handle:
            vectors.extend([[float(r[f]) for f in FEATURE_NAMES] for r in csv.DictReader(handle)])
    if not vectors:
        raise ValueError("Reproduce the baseline run first: calibration features are needed for verification")
    expected = detector.score([FeatureWindow(0, 2, dict(zip(FEATURE_NAMES, v))) for v in vectors])
    actual = np.asarray(run_js(bundle, dict(vectors=vectors)))
    difference = float(np.max(np.abs(actual - expected)))
    if difference > 1e-12:
        raise AssertionError(f"Portable score mismatch: {difference}")
    assert np.array_equal(actual > detector.threshold + 1e-12, expected > detector.threshold)
    print(f"Verified {len(vectors):,} calibration scores/flags; maximum score difference {difference:.3g}", flush=True)
    total = 0
    flags = ("model_scored", "model_raw_flagged", "model_flagged", "rules_flagged", "combined_flagged", "safety_bypass")
    for source in sorted((bundle / "examples").glob("*.csv")):
        _, reference = analyze_csv(source, detector)
        records = run_js(bundle, dict(text=source.read_text(encoding="utf-8")))["records"]
        assert len(records) == len(reference)
        for i, (a, b) in enumerate(zip(records, reference)):
            assert all(a[f] == b[f] for f in flags), (source.name, i, a, b)
            assert a["rule_reasons"] == b["rule_reasons"], (source.name, i)
            if a["model_scored"]:
                assert abs(a["model_score"] - b["model_score"]) <= 1e-12, (source.name, i)
        total += len(records)
        print(f"Verified {source.name}: {len(records):,} rows", flush=True)
    print(f"Browser/Python parity verified across {total:,} example commands", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, default=ROOT / "runs/huggingface/roverx-static-space")
    parser.add_argument("--model", type=Path, default=ROOT / "runs/baseline-seed7/model.joblib")
    args = parser.parse_args()
    verify(args.bundle, args.model)


if __name__ == "__main__":
    main()
