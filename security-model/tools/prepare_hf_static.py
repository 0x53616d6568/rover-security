"""Export the frozen forest to JSON and prepare a free static Hugging Face Space."""

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import sys
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from sklearn.ensemble._iforest import _average_path_length
from rover_guard.model import AnomalyDetector
from rover_guard.features import FEATURE_NAMES
from rover_guard.rules import RuleConfig


def prepare(model_path, output):
    model_path, output = Path(model_path).resolve(), Path(output).resolve()
    detector = AnomalyDetector.load(model_path)
    if output.with_suffix(".zip").exists():
        raise FileExistsError("ZIP already exists; choose a new destination")
    output.mkdir(parents=True, exist_ok=False)
    forest = detector.estimator
    trees = []
    for i, estimator in enumerate(forest.estimators_):
        tree = estimator.tree_
        feature_map = forest.estimators_features_[i]
        trees.append(dict(left=tree.children_left.tolist(), right=tree.children_right.tolist(),
                          feature=[int(feature_map[f]) if f >= 0 else -2 for f in tree.feature],
                          threshold=tree.threshold.tolist(),
                          path_length=(forest._decision_path_lengths[i] +
                                       forest._average_path_length_per_tree[i] - 1).tolist()))
    model = dict(schema="roverx-isolation-forest-v1", feature_names=list(FEATURE_NAMES),
                 feature_config=vars(detector.config), rule_config=vars(RuleConfig()),
                 threshold=detector.threshold, threshold_tolerance=1e-12,
                 denominator=float(len(trees) * _average_path_length([forest._max_samples])[0]),
                 trees=trees, source_sha256=hashlib.sha256(model_path.read_bytes()).hexdigest())
    (output / "model.json").write_text(json.dumps(model, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    info = dict(trees=len(trees), features=len(model["feature_names"]), threshold=detector.threshold,
                training_windows=detector.metadata["training_windows"], source_sha256=model["source_sha256"])
    (output / "model_info.json").write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
    for name in ("README.md", "index.html", "style.css", "app.js", "engine.js", "worker.js"):
        shutil.copyfile(ROOT / "hf_static" / name, output / name)
    (output / "examples").mkdir()
    names = ["SIMULATED-seed-401.csv", "SIMULATED-phone-style-seed-475.csv"]
    names += [f"SIMULATED-{kind}-seed-501.csv" for kind in
              ("throttle_reversal", "steering_flutter", "flood", "replay", "sequence_jump")]
    for name in names:
        path = ROOT / "runs/defense-seed7/raw" / name
        if path.is_file():
            shutil.copyfile(path, output / "examples" / name)
    manifest = {p.relative_to(output).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
                for p in sorted(output.rglob("*")) if p.is_file()}
    (output / "bundle_manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    with ZipFile(output.with_suffix(".zip"), "x", ZIP_DEFLATED) as archive:
        for p in sorted(output.rglob("*")):
            if p.is_file():
                archive.write(p, p.relative_to(output))
    return info


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, default=ROOT / "runs/baseline-seed7/model.joblib")
    parser.add_argument("--output", type=Path, default=ROOT / "runs/huggingface/roverx-static-space")
    args = parser.parse_args()
    info = prepare(args.model, args.output)
    print(f"Prepared static Space: {args.output.resolve()}")
    print(json.dumps(info, indent=2))


if __name__ == "__main__":
    main()
