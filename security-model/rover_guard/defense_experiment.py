"""Replay fresh synthetic sessions against fixed model, rules, and combined flags."""

import argparse
from collections import Counter
import csv
from dataclasses import asdict, replace
import hashlib
import json
import math
from pathlib import Path

from sim.simulate_attacks import ATTACK_FIELDS, ATTACK_KINDS, simulate_attack
from sim.simulate_driving import CSV_FIELDS, simulate_driving
from sim.simulate_phone_control import simulate_phone_control

from .features import CommandFrame, WindowFeatureExtractor
from .model import AnomalyDetector
from .rules import RuleConfig, RuleMonitor


MODES = ("model", "rules", "combined")


def evaluate_defense(detector, rows, rule_config=None):
    """Replay one held-out session, batching scores without changing causal windows.

    Model flags are advisory measurements. Rules simulate acceptance state but
    nothing is sent or blocked. Decoded STOP/disarm bypass every combined flag.
    Malformed payloads are rule events; invalid receiver times raise immediately.
    Feature/scoring errors abort evaluation rather than imply a healthy score.
    """
    monitor = RuleMonitor(rule_config)
    extractor = WindowFeatureExtractor(detector.config)
    identity = None
    windows, window_indices, predictions = [], [], []
    used_ids = set(detector.metadata["training_sessions"] + detector.metadata["calibration_sessions"])
    for row in rows:
        key = (row["dataset"], row["session_id"])
        if identity is not None and key != identity:
            raise ValueError("Defense evaluation requires exactly one session")
        if key[1] in used_ids:
            raise ValueError("Defense evaluation sessions must be disjoint from fitting and calibration")
        if key[0] not in ("SIMULATED_NORMAL", "SIMULATED_ATTACK"):
            raise ValueError("Unsupported evaluation provenance")
        identity = key
        if key[0] == "SIMULATED_ATTACK" and row.get("attack_active") in (None, ""):
            raise ValueError("Attack sessions require per-frame attack_active labels")
        active = int(row.get("attack_active") or 0)
        if active not in (0, 1) or key[0] == "SIMULATED_NORMAL" and active:
            raise ValueError("Invalid attack_active label")
        timestamp = float(row["timestamp_s"])
        observation = monitor.observe_wire(timestamp, row["frame"])
        prediction = dict(dataset=key[0], session_id=key[1], timestamp_s=timestamp,
                          attack_active=active, safety_bypass=int(observation.safety_bypass),
                          rule_reasons="|".join(observation.reasons),
                          rules_flagged=int(observation.flagged), model_score=None,
                          model_scored=0, model_raw_flagged=0, model_flagged=0,
                          combined_flagged=int(observation.flagged))
        if "malformed_frame" not in observation.reasons:
            window = extractor.update(CommandFrame.from_wire(timestamp, row["frame"]))
            if window is not None:
                windows.append(window)
                window_indices.append(len(predictions))
        predictions.append(prediction)
    if identity is None:
        raise ValueError("Defense evaluation requires a nonempty session")
    if windows:
        for index, score in zip(window_indices, detector.score(windows)):
            prediction = predictions[index]
            raw_flag = bool(score > detector.threshold)
            model_flag = raw_flag and not prediction["safety_bypass"]
            prediction.update(model_score=float(score), model_scored=1,
                              model_raw_flagged=int(raw_flag), model_flagged=int(model_flag),
                              combined_flagged=int(model_flag or prediction["rules_flagged"]))
    return predictions


def frame_metrics(predictions, mode, onset_s=None):
    counts = dict(true_positive=0, false_negative=0, false_positive=0, true_negative=0)
    latency = None
    for row in predictions:
        flagged = row[f"{mode}_flagged"]
        if row["attack_active"]:
            counts["true_positive" if flagged else "false_negative"] += 1
            if flagged and latency is None and onset_s is not None:
                latency = row["timestamp_s"] - onset_s
        else:
            counts["false_positive" if flagged else "true_negative"] += 1
    normal = counts["false_positive"] + counts["true_negative"]
    attack = counts["true_positive"] + counts["false_negative"]
    return dict(**counts, frames=len(predictions),
                normal_false_positive_fraction=counts["false_positive"] / normal if normal else None,
                attack_frame_recall=counts["true_positive"] / attack if attack else None,
                first_attack_flag_latency_s=latency)


def aggregate_frames(sessions):
    counts = {key: sum(s[key] for s in sessions) for key in
              ("true_positive", "false_negative", "false_positive", "true_negative")}
    normal = counts["false_positive"] + counts["true_negative"]
    attack = counts["true_positive"] + counts["false_negative"]
    return dict(**counts, frames=sum(s["frames"] for s in sessions), sessions=sessions,
                normal_false_positive_fraction=counts["false_positive"] / normal if normal else None,
                attack_frame_recall=counts["true_positive"] / attack if attack else None)


def run_defense_experiment(model_path, output_dir, *, duration_s=60.0, rule_config=None):
    """Freeze the saved baseline and rules, then evaluate new whole-session seeds.

    Defaults are experimental protocol/traffic assumptions, not fitted against
    attack scores. Baseline training/calibration and prior test seeds are unused.
    All-frame and motion-only results use explicit, separate denominators.
    """
    if not math.isfinite(duration_s) or duration_s <= 6:
        raise ValueError("duration_s must be finite and > 6")
    detector = AnomalyDetector.load(model_path)
    cfg = detector.config
    rules = rule_config or RuleConfig()
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=False)
    (output_dir / "raw").mkdir()
    detector.save(output_dir / "model.joblib")
    manifest, all_predictions = [], []
    groups, motion_groups = {}, {}

    def record(group, rows, seed, simulation_config, onset=None):
        rows = list(rows)
        predictions = evaluate_defense(detector, rows, rules)
        session_id = rows[0]["session_id"]
        raw_path = output_dir / "raw" / (session_id + ".csv")
        with raw_path.open("x", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=(*CSV_FIELDS, *ATTACK_FIELDS))
            writer.writeheader()
            writer.writerows(rows)
        for target, subset in ((groups, predictions),
                               (motion_groups, [r for r in predictions if not r["safety_bypass"]])):
            modes = target.setdefault(group, {mode: [] for mode in MODES})
            for mode in MODES:
                modes[mode].append(dict(session_id=session_id,
                                        **frame_metrics(subset, mode, onset)))
        reasons = Counter(reason for r in predictions for reason in r["rule_reasons"].split("|") if reason)
        manifest.append(dict(group=group, dataset=rows[0]["dataset"], session_id=session_id,
                             seed=seed, frames=len(rows),
                             scored_frames=sum(r["model_scored"] for r in predictions),
                             safety_bypass_frames=sum(r["safety_bypass"] for r in predictions),
                             rule_reason_counts=dict(reasons), simulation_config=asdict(simulation_config),
                             raw_csv=raw_path.relative_to(output_dir).as_posix()))
        all_predictions.extend(dict(group=group, **r) for r in predictions)

    for seed in range(401, 405):
        record("normal", simulate_driving(duration_s, seed, cfg), seed, cfg)
    periodic = replace(cfg, timing_jitter_std_s=0)
    for seed in (451, 452):
        record("periodic_normal", simulate_driving(duration_s, seed, periodic), seed, periodic)
    phone_cfg = replace(cfg, sample_rate_hz=1 / .15, timing_jitter_std_s=0)
    for seed in (475, 476):
        record("phone_style_normal", simulate_phone_control(duration_s, seed, cfg), seed, phone_cfg)
    for kind in ATTACK_KINDS:
        for seed in (501, 502):
            record(kind, simulate_attack(kind, duration_s, seed, cfg), seed, cfg, 5.0)

    report = dict(provenance="SIMULATED_ONLY", mode="OFFLINE_SHADOW", duration_s=duration_s,
                  source_model_sha256=hashlib.sha256(Path(model_path).read_bytes()).hexdigest(),
                  model=detector.metadata, threshold=detector.threshold,
                  feature_config=asdict(cfg), rule_config=asdict(rules), attack_onset_s=5.0,
                  model_scored_frames=sum(r["model_scored"] for r in all_predictions),
                  safety_bypass_frames=sum(r["safety_bypass"] for r in all_predictions),
                  evaluation={group: {mode: aggregate_frames(values) for mode, values in modes.items()}
                              for group, modes in groups.items()},
                  motion_only_evaluation={group: {mode: aggregate_frames(values) for mode, values in modes.items()}
                                          for group, modes in motion_groups.items()},
                  sessions=manifest,
                  limitations=[
                      "Simulation only; no live transport, enforcement, strikes, authentication, or watchdog.",
                      "Fixed saved model and default rules; no training or threshold selection on these new test sessions.",
                      "Every command is counted, including warmup; unscored model commands have no model flag.",
                      "STOP/disarm bypass model and rule flags; raw model scores remain visible for diagnostics.",
                      "All-frame recall counts injection-period STOP/disarm as missed labels; motion-only results exclude them.",
                      "Sequence state advances on valid bounded steps even when rate/slew rules flag a command; invalid jumps never rebase it.",
                      "Slew checks reference last rule-passing command or normalized safety command; rates use normalized axis units/s.",
                      "First frame establishes sequence/axes; reset requires a trusted new session; rollover is not accepted automatically.",
                      "Rule thresholds are unvalidated assumptions; real joystick steps and event-driven bursts can produce false alarms.",
                      "Phone-style control approximates heartbeat, quantization, and intent steps; it is not an app emulator or hardware recording.",
                      "New seeds share simulator templates and do not establish real-world generalization.",
                  ])
    with (output_dir / "scores.csv").open("x", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=tuple(all_predictions[0]))
        writer.writeheader()
        writer.writerows(all_predictions)
    with (output_dir / "report.json").open("x", encoding="utf-8") as handle:
        json.dump(report, handle, indent=2, allow_nan=False)
        handle.write("\n")
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True, help="Trusted local baseline artifact")
    parser.add_argument("--output", type=Path, required=True, help="New run directory")
    parser.add_argument("--duration", type=float, default=60)
    args = parser.parse_args()
    try:
        report = run_defense_experiment(args.model, args.output, duration_s=args.duration)
    except (ValueError, OSError) as exc:
        parser.exit(1, f"Error: {exc}\n")
    print(f"SIMULATED ONLY: fixed-model/rules comparison written to {args.output}")
    for group, modes in report["evaluation"].items():
        print(group)
        for mode, metrics in modes.items():
            fpr = metrics["normal_false_positive_fraction"]
            recall = metrics["attack_frame_recall"]
            fpr_text = f"{fpr:.2%}" if fpr is not None else "N/A"
            recall_text = f"{recall:.2%}" if recall is not None else "N/A"
            print(f"  {mode}: normal FPR={fpr_text}, attack-frame recall={recall_text}")


if __name__ == "__main__":
    main()
