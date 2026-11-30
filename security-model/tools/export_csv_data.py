"""Bundle all full-run data as CSV, preserving source identity and split roles."""

import argparse
import csv
import hashlib
import json
from pathlib import Path
import shutil
import sys
from zipfile import ZipFile, ZIP_DEFLATED


RUNS = Path(__file__).resolve().parents[1] / "runs"
sys.path.insert(0, str(RUNS.parent))

from rover_guard.config import GuardConfig
from rover_guard.features import FEATURE_NAMES, FeatureWindow, extract_csv
from rover_guard.model import AnomalyDetector


OUT = RUNS / "exports" / "RoverX_all_model_csv"
ENTRIES = []


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def register(path, role, origin, kind="original_copy"):
    with path.open(newline="", encoding="utf-8") as handle:
        count = sum(1 for _ in csv.DictReader(handle))
    ENTRIES.append(dict(file=path.relative_to(OUT).as_posix(), role=role,
                        rows=count, kind=kind, source=origin, sha256=digest(path)))
    return count


def copy_csv(source, target, role):
    target.parent.mkdir(parents=True, exist_ok=True)
    with source.open("rb") as src, target.open("xb") as dst:
        shutil.copyfileobj(src, dst)
    assert digest(source) == digest(target)
    register(target, role, source.relative_to(RUNS.parent).as_posix())


def combine(sources, target, role, columns=None):
    target.parent.mkdir(parents=True, exist_ok=True)
    count = 0
    with target.open("x", newline="", encoding="utf-8") as handle:
        writer = None
        for source in sources:
            with source.open(newline="", encoding="utf-8") as src:
                reader = csv.DictReader(src)
                fields = list(columns or reader.fieldnames)
                if writer is None:
                    writer = csv.DictWriter(handle, fieldnames=fields)
                    writer.writeheader()
                assert writer.fieldnames == fields
                for row in reader:
                    writer.writerow({name: row[name] for name in fields})
                    count += 1
    register(target, role, "Ordered concatenation of the corresponding per-session CSVs", "combined")
    return count


def write_rows(target, fields, rows, role):
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("x", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)
    register(target, role, "Existing full-run report.json files", "report_export")


def main():
    global OUT
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=OUT, help="New CSV folder; also creates its .zip archive")
    args = parser.parse_args()
    OUT = args.output.resolve()
    zip_path = OUT.with_suffix(".zip")
    if zip_path.exists():
        parser.error(f"Archive already exists: {zip_path}")
    for run in ("baseline-seed7", "defense-seed7"):
        if not (RUNS / run / "report.json").is_file():
            parser.error(f"Missing runs/{run}/report.json; reproduce the documented full runs first")
    OUT.mkdir(parents=True, exist_ok=False)
    ENTRIES.clear()
    baseline = json.loads((RUNS / "baseline-seed7/report.json").read_text())
    defense = json.loads((RUNS / "defense-seed7/report.json").read_text())
    train_sources, calibration_sources = [], []
    for session in baseline["sessions"]:
        split = session["split"]
        for key, subdir in (("raw_csv", "raw"), ("feature_csv", "features")):
            source = RUNS / "baseline-seed7" / session[key]
            copy_csv(source, OUT / "baseline" / split / subdir / source.name, split)
        if split == "training":
            train_sources.append(RUNS / "baseline-seed7" / session["feature_csv"])
        elif split == "calibration":
            calibration_sources.append(RUNS / "baseline-seed7" / session["feature_csv"])
    assert [s["session_id"] for s in baseline["sessions"] if s["split"] == "training"] == baseline["model"]["training_sessions"]
    assert [s["session_id"] for s in baseline["sessions"] if s["split"] == "calibration"] == baseline["model"]["calibration_sessions"]
    for sources, name, role, expected in (
        (train_sources, "training", "training", baseline["model"]["training_windows"]),
        (calibration_sources, "calibration", "calibration", baseline["model"]["calibration_windows"]),
    ):
        metadata_count = combine(sources, OUT / f"{name}_features_with_metadata.csv", role)
        matrix_count = combine(sources, OUT / f"{name}_matrix.csv", role, FEATURE_NAMES)
        assert metadata_count == matrix_count == expected
    print("Copied baseline raw/features; exported exact training and calibration matrices", flush=True)

    cfg = GuardConfig(**defense["feature_config"])
    detector = AnomalyDetector.load(RUNS / "defense-seed7/model.joblib")
    with (RUNS / "defense-seed7/scores.csv").open(newline="", encoding="utf-8") as handle:
        expected_scores = {(r["session_id"], float(r["timestamp_s"])): float(r["model_score"])
                           for r in csv.DictReader(handle) if r["model_scored"] == "1"}
    verified = 0
    for session in defense["sessions"]:
        source = RUNS / "defense-seed7" / session["raw_csv"]
        group = session["group"]
        role = "normal_testing" if session["dataset"] == "SIMULATED_NORMAL" else "attack_testing_only"
        copy_csv(source, OUT / "defense" / group / "raw" / source.name, role)
        target = OUT / "defense" / group / "features" / source.name
        target.parent.mkdir(parents=True, exist_ok=True)
        extracted_count = extract_csv(source, target, cfg)
        assert extracted_count == session["scored_frames"]
        with target.open(newline="", encoding="utf-8") as handle:
            rows = list(csv.DictReader(handle))
        windows = [FeatureWindow(float(r["timestamp_s"]), int(r["sample_count"]),
                                 {name: float(r[name]) for name in FEATURE_NAMES}) for r in rows]
        for row, score in zip(rows, detector.score(windows)):
            assert float(score) == expected_scores[(row["session_id"], float(row["timestamp_s"]))]
            verified += 1
        register(target, role, "Reconstructed from " + source.relative_to(RUNS.parent).as_posix(),
                 "reconstructed_features_scores_verified")
    assert verified == defense["model_scored_frames"]
    print(f"Exported defense sessions; verified {verified:,} reconstructed feature scores", flush=True)

    for run in ("baseline-seed7", "defense-seed7"):
        copy_csv(RUNS / run / "scores.csv", OUT / "results" / f"{run}_scores.csv", "evaluation_results")
    for source in sorted((RUNS.parent / "data/sim").glob("*.csv")):
        copy_csv(source, OUT / "standalone_examples" / source.name, "standalone_example_not_additional_training")

    metric_rows = []
    session_rows = []
    for run, report in (("baseline-seed7", baseline), ("defense-seed7", defense)):
        for metric_set in ("evaluation", "motion_only_evaluation"):
            for group, values in report.get(metric_set, {}).items():
                modes = values if run == "defense-seed7" else {"model": values}
                for mode, metrics in modes.items():
                    prefix = dict(run=run, metric_set=metric_set, scenario=group, method=mode,
                                  unit="windows" if run == "baseline-seed7" else "commands")
                    metric_rows.append(dict(prefix, **{k:v for k,v in metrics.items() if k != "sessions"}))
                    session_rows.extend(dict(prefix, **s) for s in metrics["sessions"])
    fields = ["run", "metric_set", "scenario", "method", "unit", "session_id", "windows", "frames",
              "true_positive", "false_negative", "false_positive", "true_negative",
              "normal_false_positive_fraction", "attack_window_recall", "attack_frame_recall",
              "first_attack_flag_latency_s"]
    write_rows(OUT / "results/aggregate_metrics.csv", [f for f in fields if f != "session_id"], metric_rows, "evaluation_results")
    write_rows(OUT / "results/session_metrics.csv", fields, session_rows, "evaluation_results")
    settings = []
    for run, report in (("baseline-seed7", baseline), ("defense-seed7", defense)):
        for section in ("feature_config", "rule_config", "model"):
            settings.extend(dict(run=run, section=section, name=k,
                                 value=json.dumps(v) if isinstance(v, (list, dict)) else v)
                            for k,v in report.get(section, {}).items())
        settings.extend(dict(run=run, section="experiment", name=k, value=report[k])
                        for k in ("duration_s", "threshold", "attack_onset_s"))
    write_rows(OUT / "results/configuration.csv", ["run", "section", "name", "value"], settings, "configuration")

    manifest = OUT / "manifest.csv"
    with manifest.open("x", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=["file", "role", "rows", "kind", "source", "sha256"])
        writer.writeheader()
        writer.writerows(ENTRIES)
    (OUT / "README.txt").write_text(
        "RoverX - ALL MODEL DATA (CSV)\n\n"
        "SIMULATED ONLY. No rover recordings are included.\n\n"
        "START HERE:\n"
        f"training_matrix.csv: exact 14 numerical columns, {baseline['model']['training_windows']:,} fitting rows; no labels.\n"
        "training_features_with_metadata.csv: the same rows plus session/time provenance.\n"
        f"calibration_matrix.csv: {baseline['model']['calibration_windows']:,} normal rows used to choose the threshold, not fit trees.\n"
        "calibration_features_with_metadata.csv: calibration with provenance.\n\n"
        "baseline/training: original normal commands and features for seeds 1-8.\n"
        "baseline/calibration: original normal commands/features for seeds 101-104.\n"
        "baseline/test*: original held-out normal and attack data.\n"
        "defense: fresh normal controls and five attack scenarios, grouped by scenario.\n"
        "results: per-window/per-command scores, aggregate/session metrics, configuration.\n"
        "standalone_examples: earlier normal seed-7 demonstration files; not extra training rows.\n\n"
        "Attack data was NEVER used for fitting or normal calibration.\n"
        "Baseline original files are copied byte-for-byte. Defense feature CSVs were not\n"
        "originally saved: they were reconstructed from the frozen raw commands and\n"
        f"configuration. All {verified:,} reconstructed scores match the original results exactly.\n"
        "manifest.csv records role, row count, source and SHA-256 for each data file.\n"
        "Matrix rows follow the original fitting/calibration session order and feature order.\n"
        "Timestamps are seconds; attacks begin at 5 seconds; attack_active=1 labels the\n"
        "injection period including safety commands. The raw frame is authoritative.\n"
        "Model scores are not probabilities. Baseline metrics use windows; defense\n"
        "metrics use commands, with separate motion-only results. Percentages in CSV\n"
        "are fractions: 0.01 means 1%. Blank scores/latencies mean unavailable, not zero.\n",
        encoding="utf-8")
    csv_files = list(OUT.rglob("*.csv"))
    assert len(csv_files) == len(ENTRIES) + 1
    for entry in ENTRIES:
        assert digest(OUT / entry["file"]) == entry["sha256"]
    with zip_path.open("xb") as handle:
        with ZipFile(handle, "w", ZIP_DEFLATED) as archive:
            for path in sorted(OUT.rglob("*")):
                if path.is_file():
                    archive.write(path, Path(OUT.name) / path.relative_to(OUT))
    with ZipFile(zip_path) as archive:
        assert archive.testzip() is None
        assert len(archive.namelist()) == len(csv_files) + 1
    print(f"Verified {len(csv_files)} CSVs. Folder: {OUT}", flush=True)
    print(f"ZIP: {zip_path} ({zip_path.stat().st_size:,} bytes)", flush=True)


if __name__ == "__main__":
    main()
