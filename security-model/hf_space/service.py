"""Bounded CSV inference; uploads are data only, never executable model artifacts."""

import csv
from dataclasses import replace
import io
import math
from pathlib import Path

from rover_guard.features import CommandFrame, FEATURE_NAMES, FeatureWindow, WindowFeatureExtractor
from rover_guard.rules import RuleMonitor


MAX_BYTES = 15 * 1024 * 1024
MAX_ROWS = 20000
MAX_WINDOW_FRAMES = 1000


def analyze_csv(path, detector):
    path = Path(path)
    if path.stat().st_size > MAX_BYTES:
        raise ValueError("CSV exceeds the 15 MiB upload limit")
    with path.open(newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        headers = reader.fieldnames or []
        if not headers or len(headers) != len(set(headers)):
            raise ValueError("CSV needs unique column headers")
        raw = "frame" in headers
        required = {"timestamp_s", "frame"} if raw else set(FEATURE_NAMES)
        if not required.issubset(headers):
            raise ValueError("Upload raw commands (timestamp_s,frame) or all 14 feature columns")
        rows = []
        for row in reader:
            if len(rows) >= MAX_ROWS:
                raise ValueError("CSV exceeds the 20,000-row limit; split it by session")
            if None in row or any(value is None for value in row.values()):
                raise ValueError(f"CSV row {reader.line_num} has the wrong number of fields")
            rows.append(row)
    if not rows:
        raise ValueError("CSV contains no data rows")
    predictions, windows, indices = [], [], []
    extractor = WindowFeatureExtractor(replace(detector.config,
                                               max_window_frames=min(MAX_WINDOW_FRAMES, detector.config.max_window_frames)))
    monitor = RuleMonitor()
    previous = None
    seen = set()
    for index, row in enumerate(rows):
        identity = (row.get("dataset", "UNLABELED"), row.get("session_id", "uploaded-session"))
        if identity != previous:
            if identity in seen:
                raise ValueError("Keep each session contiguous; a session reappeared after another session")
            seen.add(identity)
            previous = identity
            extractor.reset()
            monitor.reset()
        record = dict(row=index + 1, dataset=identity[0], session_id=identity[1],
                      timestamp_s=row.get("timestamp_s", ""), model_score=None,
                      model_scored=0, model_raw_flagged=0, model_flagged=0,
                      rules_flagged=None if not raw else 0,
                      combined_flagged=None if not raw else 0,
                      safety_bypass=None if not raw else 0, rule_reasons="")
        try:
            if raw:
                timestamp = float(row["timestamp_s"])
                if not math.isfinite(timestamp) or timestamp < 0:
                    raise ValueError("Receiver timestamps must be finite and nonnegative")
                record["timestamp_s"] = timestamp
                if len(row["frame"]) > 1024:
                    raise ValueError("Command payload exceeds 1024 characters")
                observation = monitor.observe_wire(timestamp, row["frame"])
                record.update(rules_flagged=int(observation.flagged),
                              combined_flagged=int(observation.flagged),
                              safety_bypass=int(observation.safety_bypass),
                              rule_reasons="|".join(observation.reasons))
                if "malformed_frame" not in observation.reasons:
                    window = extractor.update(CommandFrame.from_wire(timestamp, row["frame"]))
                    if window is not None:
                        indices.append(index)
                        windows.append(window)
            else:
                # Feature matrices need no invented timestamps or provenance labels.
                values = {name: float(row[name]) for name in FEATURE_NAMES}
                windows.append(FeatureWindow(0, 2, values))
                indices.append(index)
        except (ValueError, OverflowError) as exc:
            raise ValueError(f"Data row {index + 1}: {exc}") from exc
        predictions.append(record)
    if windows:
        scores = detector.score(windows)
        for index, score in zip(indices, scores):
            record = predictions[index]
            flagged = bool(score > detector.threshold)
            effective = flagged and not record["safety_bypass"]
            record.update(model_score=float(score), model_scored=1,
                          model_raw_flagged=int(flagged), model_flagged=int(effective))
            if raw:
                record["combined_flagged"] = int(effective or record["rules_flagged"])
    summary = dict(input_type="raw commands: model + rules" if raw else "features: model only",
                   rows=len(predictions), sessions=len(seen), scored_windows=len(windows),
                   unscored_rows=len(predictions) - len(windows), threshold=detector.threshold,
                   model_alerts=sum(p["model_flagged"] for p in predictions),
                   rule_alerts=sum(p["rules_flagged"] or 0 for p in predictions) if raw else None,
                   combined_alerts=sum(p["combined_flagged"] or 0 for p in predictions) if raw else None,
                   safety_bypass_rows=sum(p["safety_bypass"] or 0 for p in predictions) if raw else None,
                   note="Scores are not probabilities. Alert counts are not accuracy or attack attribution.")
    return summary, predictions


def results_csv(predictions):
    buffer = io.StringIO(newline="")
    writer = csv.DictWriter(buffer, fieldnames=tuple(predictions[0]))
    writer.writeheader()
    for row in predictions:
        # Keep user-supplied metadata literal when downloaded CSVs are opened in Excel.
        safe = {key: "'" + value if isinstance(value, str) and value.startswith(("=", "+", "-", "@", "\t", "\r"))
                else value for key, value in row.items()}
        writer.writerow(safe)
    return buffer.getvalue()
