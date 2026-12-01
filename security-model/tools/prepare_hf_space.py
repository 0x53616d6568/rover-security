"""Build a minimal, hash-verified Hugging Face Space directory and ZIP."""

import argparse
import hashlib
from importlib.metadata import version
import json
from pathlib import Path
import shutil
import sys
from zipfile import ZipFile, ZIP_DEFLATED


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from rover_guard.model import AnomalyDetector


def prepare(model_path, output):
    model_path, output = Path(model_path).resolve(), Path(output).resolve()
    detector = AnomalyDetector.load(model_path)
    if output.with_suffix(".zip").exists():
        raise FileExistsError("ZIP already exists; choose a new output directory")
    output.mkdir(parents=True, exist_ok=False)

    def copy(source, name):
        target = output / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)

    copy(ROOT / "hf_space/app.py", "app.py")
    copy(ROOT / "hf_space/README.md", "README.md")
    for name in ("__init__.py", "service.py"):
        copy(ROOT / "hf_space" / name, "hf_space/" + name)
    for name in ("__init__.py", "config.py", "features.py", "model.py", "rules.py"):
        copy(ROOT / "rover_guard" / name, "rover_guard/" + name)
    copy(model_path, "model.joblib")
    manifest = dict(sha256=hashlib.sha256(model_path.read_bytes()).hexdigest(),
                    threshold=detector.threshold, model=detector.metadata,
                    feature_config=vars(detector.config))
    (output / "model_manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    pins = {name: version(name) for name in ("gradio", "scikit-learn", "numpy", "scipy", "joblib", "pandas")}
    if pins["gradio"] != "6.32.0":
        raise ValueError("Install requirements-space.txt so the app and Space SDK use the tested Gradio version")
    (output / "requirements.txt").write_text("".join(f"{name}=={v}\n" for name, v in pins.items()))
    examples = ["SIMULATED-seed-401.csv", "SIMULATED-phone-style-seed-475.csv"]
    examples += [f"SIMULATED-{kind}-seed-501.csv" for kind in
                 ("throttle_reversal", "steering_flutter", "flood", "replay", "sequence_jump")]
    for name in examples:
        source = ROOT / "runs/defense-seed7/raw" / name
        if source.is_file():
            copy(source, "examples/" + name)
    hashes = {p.relative_to(output).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
              for p in sorted(output.rglob("*")) if p.is_file()}
    (output / "bundle_manifest.json").write_text(json.dumps(hashes, indent=2) + "\n")
    with ZipFile(output.with_suffix(".zip"), "x", ZIP_DEFLATED) as archive:
        for path in sorted(output.rglob("*")):
            if path.is_file():
                archive.write(path, path.relative_to(output))
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, default=ROOT / "runs/baseline-seed7/model.joblib")
    parser.add_argument("--output", type=Path, default=ROOT / "runs/huggingface/roverx-guard-space")
    args = parser.parse_args()
    manifest = prepare(args.model, args.output)
    print(f"Prepared Space: {args.output.resolve()}")
    print(f"ZIP: {args.output.resolve().with_suffix('.zip')}")
    print(f"Verified model SHA-256: {manifest['sha256']}")


if __name__ == "__main__":
    main()
