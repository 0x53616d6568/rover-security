"""Reproducible offline simulation, normal-only training, and held-out evaluation."""

import argparse
from dataclasses import asdict, replace
import csv
import json
import math
from pathlib import Path

from sim.simulate_attacks import ATTACK_FIELDS, ATTACK_KINDS, simulate_attack
from sim.simulate_driving import CSV_FIELDS, simulate_driving

from .config import GuardConfig
from .features import CommandFrame, WindowFeatureExtractor, extract_csv
from .model import FeatureSession, fit_detector


def extract_session(rows, config=None):
    """Measure one session from its authoritative wire payload and arrival times."""
    extractor = WindowFeatureExtractor(config)
    windows = []
    identity = None
    for row in rows:
        key = (row["dataset"], row["session_id"])
        if identity is not None and key != identity:
            raise ValueError("extract_session requires exactly one session")
        identity = key
        window = extractor.update(CommandFrame.from_wire(row["timestamp_s"], row["frame"]))
        if window is not None:
            windows.append(window)
    if identity is None or not windows:
        raise ValueError("Session must contain feature windows after warmup")
    return FeatureSession(*identity, tuple(windows))


def evaluate_session(detector, session, attack_onset_s=None):
    """Return per-window counts and first flag latency; scoring never drops frames."""
    used_ids = detector.metadata["training_sessions"] + detector.metadata["calibration_sessions"]
    if session.session_id in used_ids:
        raise ValueError("Evaluation sessions must be disjoint from fitting and calibration")
    if session.dataset == "SIMULATED_NORMAL":
        if attack_onset_s is not None:
            raise ValueError("Normal sessions cannot have attack onset labels")
    elif session.dataset == "SIMULATED_ATTACK":
        if attack_onset_s is None or not math.isfinite(attack_onset_s) or attack_onset_s < 0:
            raise ValueError("Attack sessions require a finite nonnegative onset")
    else:
        raise ValueError("Unsupported evaluation provenance")
    scores = detector.score(session.windows)
    counts = dict(true_positive=0, false_negative=0, false_positive=0, true_negative=0)
    predictions = []
    first_flag = None
    for window, score in zip(session.windows, scores):
        positive = attack_onset_s is not None and window.timestamp_s >= attack_onset_s
        flagged = bool(score > detector.threshold)
        key = ("true_positive" if flagged else "false_negative") if positive else (
            "false_positive" if flagged else "true_negative")
        counts[key] += 1
        if positive and flagged and first_flag is None:
            first_flag = window.timestamp_s - attack_onset_s
        predictions.append(dict(dataset=session.dataset, session_id=session.session_id,
                                timestamp_s=window.timestamp_s, attack_active=int(positive),
                                anomaly_score=float(score), flagged=int(flagged)))
    normal_count = counts["false_positive"] + counts["true_negative"]
    attack_count = counts["true_positive"] + counts["false_negative"]
    metrics = dict(session_id=session.session_id, windows=len(scores), **counts,
                   normal_false_positive_fraction=counts["false_positive"] / normal_count if normal_count else None,
                   attack_window_recall=counts["true_positive"] / attack_count if attack_count else None,
                   first_attack_flag_latency_s=first_flag)
    return metrics, predictions


def aggregate_metrics(metrics):
    keys = ("true_positive", "false_negative", "false_positive", "true_negative")
    counts = {key: sum(m[key] for m in metrics) for key in keys}
    normal = counts["false_positive"] + counts["true_negative"]
    attack = counts["true_positive"] + counts["false_negative"]
    return dict(**counts, windows=sum(m["windows"] for m in metrics), sessions=metrics,
                normal_false_positive_fraction=counts["false_positive"] / normal if normal else None,
                attack_window_recall=counts["true_positive"] / attack if attack else None)


def run_experiment(output_dir, *, duration_s=60.0, target_fpr=0.01, seed=7,
                   config=None, n_estimators=200):
    """Create a new run directory. Never overwrite an existing run.

    Seed ranges separate whole normal sessions: 1..8 training, 101..104
    calibration, 201..204 testing. Periodic normal controls and attack scenarios
    are test-only. Attack scores cannot affect fitting or the fixed threshold.
    """
    if not math.isfinite(duration_s) or duration_s <= 6:
        raise ValueError("duration_s must be finite and > 6 (attack onset is 5 seconds)")
    if not math.isfinite(target_fpr) or not 0 <= target_fpr < 1:
        raise ValueError("target_fpr must be in [0, 1)")
    cfg = config or GuardConfig()
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=False)
    raw_dir = output_dir / "raw"
    feature_dir = output_dir / "features"
    raw_dir.mkdir()
    feature_dir.mkdir()
    manifest = []

    def record(rows, split, session_seed, simulation_config):
        rows = list(rows)
        session = extract_session(rows, cfg)
        filename = session.session_id + ".csv"
        raw_path = raw_dir / filename
        with raw_path.open("x", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=(*CSV_FIELDS, *ATTACK_FIELDS))
            writer.writeheader()
            writer.writerows(rows)
        feature_path = feature_dir / filename
        extract_csv(raw_path, feature_path, cfg)
        manifest.append(dict(split=split, dataset=session.dataset, session_id=session.session_id,
                             seed=session_seed, frames=len(rows), windows=len(session.windows),
                             simulation_config=asdict(simulation_config),
                             raw_csv=raw_path.relative_to(output_dir).as_posix(),
                             feature_csv=feature_path.relative_to(output_dir).as_posix()))
        return session

    training = [record(simulate_driving(duration_s, s, cfg), "training", s, cfg) for s in range(1, 9)]
    calibration = [record(simulate_driving(duration_s, s, cfg), "calibration", s, cfg)
                   for s in range(101, 105)]
    detector = fit_detector(training, calibration, config=cfg, target_fpr=target_fpr,
                            seed=seed, n_estimators=n_estimators)
    detector.save(output_dir / "model.joblib")
    groups = {}
    predictions = []

    def evaluate(group, session, onset=None):
        metrics, rows = evaluate_session(detector, session, onset)
        groups.setdefault(group, []).append(metrics)
        predictions.extend(dict(group=group, **row) for row in rows)

    for s in range(201, 205):
        evaluate("normal", record(simulate_driving(duration_s, s, cfg), "test", s, cfg))
    periodic_cfg = replace(cfg, timing_jitter_std_s=0)
    for s in (251, 252):
        evaluate("periodic_normal", record(simulate_driving(duration_s, s, periodic_cfg),
                                           "test_periodic_normal", s, periodic_cfg))
    for kind in ATTACK_KINDS:
        for s in (301, 302):
            evaluate(kind, record(simulate_attack(kind, duration_s, s, cfg), "test_attack", s, cfg), 5.0)

    report = dict(provenance="SIMULATED_ONLY", duration_s=duration_s,
                  feature_config=asdict(cfg), model=detector.metadata, threshold=detector.threshold,
                  flag_rule="anomaly_score > threshold", attack_onset_s=5.0,
                  evaluation={name: aggregate_metrics(values) for name, values in groups.items()},
                  sessions=manifest,
                  limitations=[
                      "No hardware or real-driver validation; synthetic results do not establish field performance.",
                      "Overlapping windows are correlated; calibration target is not a field false-positive guarantee.",
                      "Normal behavior uses one synthetic driving template; seed separation does not remove simulator bias.",
                      "Isolation Forest scores are not probabilities; 0.85 has no assumed meaning here.",
                      "Features constant in normal training cannot be split by Isolation Forest; inspect constant_training_features.",
                      "Sequence replay and jumps still require deterministic rules, regardless of model recall.",
                      "Attack labels cover the injection period including STOP frames and initial mixed windows.",
                      "No live Guard, strike handling, quarantine, or STOP policy is implemented by this experiment.",
                  ])
    with (output_dir / "scores.csv").open("x", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=tuple(predictions[0]))
        writer.writeheader()
        writer.writerows(predictions)
    with (output_dir / "report.json").open("x", encoding="utf-8") as handle:
        json.dump(report, handle, indent=2, allow_nan=False)
        handle.write("\n")
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True, help="New run directory")
    parser.add_argument("--duration", type=float, default=60.0, help="Seconds per session (> 6)")
    parser.add_argument("--target-fpr", type=float, default=0.01, help="Normal calibration window target")
    parser.add_argument("--seed", type=int, default=7, help="Forest random seed")
    args = parser.parse_args()
    try:
        report = run_experiment(args.output, duration_s=args.duration,
                                target_fpr=args.target_fpr, seed=args.seed)
    except (ValueError, OSError) as exc:
        parser.exit(1, f"Error: {exc}\n")
    print(f"SIMULATED ONLY: model and report written to {args.output}")
    print(f"Threshold: {report['threshold']:.6f}; scores are not probabilities")
    for name, metrics in report["evaluation"].items():
        fpr = metrics["normal_false_positive_fraction"]
        recall = metrics["attack_window_recall"]
        print(f"{name}: normal FPR={fpr:.2%}" + (f", attack-window recall={recall:.2%}" if recall is not None else ""))


if __name__ == "__main__":
    main()
