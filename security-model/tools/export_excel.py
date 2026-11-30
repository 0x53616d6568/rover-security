"""Export existing local simulation CSVs to readable, filterable Excel files."""

import argparse
import csv
import json
from pathlib import Path

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter


ROOT = Path(__file__).resolve().parents[1] / "runs"
OUT = ROOT / "exports"
TEXT_COLUMNS = {"dataset", "session_id", "phase", "frame", "attack_kind", "group",
                "rule_reasons", "scenario", "method", "metric_unit", "source"}
HEADER_FILL = PatternFill("solid", fgColor="17365D")
ALERT_FILL = PatternFill("solid", fgColor="F8CBAD")
ATTACK_FILL = PatternFill("solid", fgColor="FFE699")
SAFE_FILL = PatternFill("solid", fgColor="BDD7EE")


def add_sheet(book, title, fields, rows):
    sheet = book.create_sheet(title)
    sheet.freeze_panes = "A2"
    sheet.sheet_view.zoomScale = 90
    for index, name in enumerate(fields, 1):
        width = 22
        if name == "frame":
            width = 57
        elif name in {"session_id", "rule_reasons", "source"}:
            width = 48
        elif name == "dataset":
            width = 24
        elif len(name) > 22:
            width = min(39, len(name) + 2)
        sheet.column_dimensions[get_column_letter(index)].width = width
    header = []
    for name in fields:
        cell = WriteOnlyCell(sheet, value=name)
        cell.fill = HEADER_FILL
        cell.font = Font(color="FFFFFF", bold=True)
        header.append(cell)
    sheet.append(header)
    count = 0
    for row in rows:
        values = []
        for name in fields:
            value = row.get(name)
            if value == "":
                value = None
            if isinstance(value, str) and name not in TEXT_COLUMNS:
                try:
                    value = float(value) if any(c in value.lower() for c in ".e") else int(value)
                except ValueError:
                    pass
            cell = WriteOnlyCell(sheet, value=value)
            if isinstance(value, str):
                cell.data_type = "s"
            if isinstance(value, float):
                cell.number_format = "0.000000000" if name == "timestamp_s" else "0.000000"
                if name.endswith(("fraction", "recall")):
                    cell.number_format = "0.00%"
            if value == 1:
                if name in {"flagged", "rules_flagged", "model_flagged", "combined_flagged"}:
                    cell.fill = ALERT_FILL
                elif name == "attack_active":
                    cell.fill = ATTACK_FILL
                elif name == "safety_bypass":
                    cell.fill = SAFE_FILL
            values.append(cell)
        sheet.append(values)
        count += 1
    sheet.auto_filter.ref = f"A1:{get_column_letter(len(fields))}{count + 1}"
    return count


def make_book(filename, sources, summary_sheets=()):
    book = Workbook(write_only=True)
    contents = book.create_sheet("READ_ME")
    contents.column_dimensions["A"].width = 30
    contents.column_dimensions["B"].width = 105
    contents.append(["RoverX simulation export", "SIMULATED ONLY: no hardware performance validation"])
    contents.append(["How to read", "Each data sheet has frozen headers and column filters."])
    contents.append(["Colors", "Orange: injection period. Red: alert flag. Blue: STOP/disarm bypass."])
    contents.append(["Timing", "Seconds from session start; attacks begin at 5 seconds."])
    contents.append(["Labels", "attack_active labels the injection period, including safety commands."])
    contents.append(["Model scores", "Higher means more unusual; these are not attack probabilities."])
    contents.append(["Missing scores", "Blank score cells mean no feature window was available, e.g. warmup."])
    contents.append(["Safety bypass", "STOP/disarm suppress effective flags in the defense experiment."])
    contents.append(["Comparison", "Baseline uses windows; defense uses commands. Compare equal denominators."])
    contents.append([])
    contents.append(["Worksheet", "Source", "Data rows"])
    manifest = []
    for title, source in sources:
        with source.open(newline="", encoding="utf-8") as handle:
            reader = csv.DictReader(handle)
            count = add_sheet(book, title, reader.fieldnames, reader)
        contents.append([title, source.relative_to(ROOT).as_posix(), count])
        manifest.append(dict(sheet=title, source=source.relative_to(ROOT).as_posix(), rows=count))
    for title, fields, rows in summary_sheets:
        count = add_sheet(book, title, fields, rows)
        contents.append([title, "Derived from existing report.json aggregates", count])
        manifest.append(dict(sheet=title, source="report aggregates", rows=count))
    target = OUT / filename
    with target.open("xb") as handle:
        book.save(handle)
    print(f"Exported {target.name}: {len(manifest)} data sheets", flush=True)
    return dict(file=filename, sheets=manifest)


def session_sources(run, subfolder):
    for source in sorted((ROOT / run / subfolder).glob("*.csv")):
        name = source.stem.removeprefix("SIMULATED-")
        name = name.replace("phone-style", "phone_style").replace("-seed-", "_")
        if name.startswith("seed-"):
            name = "normal_" + name.removeprefix("seed-")
        yield name[:31], source


def summaries():
    fields = ["scenario", "method", "metric_unit", "true_positive", "false_negative",
              "false_positive", "true_negative", "normal_false_positive_fraction", "attack_recall"]
    baseline = json.loads((ROOT / "baseline-seed7/report.json").read_text())
    defense = json.loads((ROOT / "defense-seed7/report.json").read_text())
    rows = [dict(scenario=group, method="model", metric_unit="feature windows",
                 **{k: v for k, v in metrics.items() if k in fields},
                 attack_recall=metrics["attack_window_recall"])
            for group, metrics in baseline["evaluation"].items()]
    result = [("Baseline_summary", fields, rows)]
    for key, title, unit in (("evaluation", "Defense_summary", "all commands"),
                             ("motion_only_evaluation", "Motion_only_summary", "motion commands")):
        rows = [dict(scenario=group, method=mode, metric_unit=unit,
                     **{k: v for k, v in metrics.items() if k in fields},
                     attack_recall=metrics["attack_frame_recall"])
                for group, modes in defense[key].items() for mode, metrics in modes.items()]
        result.append((title, fields, rows))
    return result


def main():
    global OUT
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=OUT, help="Directory for four Excel workbooks and their manifest")
    args = parser.parse_args()
    OUT = args.output.resolve()
    filenames = ("RoverX_simulated_sessions.xlsx", "RoverX_detection_results.xlsx",
                 "RoverX_baseline_sessions.xlsx", "RoverX_baseline_features.xlsx", "export_manifest.json")
    for run in ("baseline-seed7", "defense-seed7"):
        if not (ROOT / run / "report.json").is_file():
            parser.error(f"Missing runs/{run}/report.json; reproduce the documented full runs first")
    if any((OUT / name).exists() for name in filenames):
        parser.error("An export file already exists; use a new --output directory")
    OUT.mkdir(parents=True, exist_ok=True)
    exports = [make_book("RoverX_simulated_sessions.xlsx", session_sources("defense-seed7", "raw")),
               make_book("RoverX_detection_results.xlsx", [
                   ("Baseline_scores", ROOT / "baseline-seed7/scores.csv"),
                   ("Defense_scores", ROOT / "defense-seed7/scores.csv")], summaries()),
               make_book("RoverX_baseline_sessions.xlsx", session_sources("baseline-seed7", "raw")),
               make_book("RoverX_baseline_features.xlsx", session_sources("baseline-seed7", "features"))]
    with (OUT / "export_manifest.json").open("x", encoding="utf-8") as handle:
        json.dump(dict(provenance="SIMULATED_ONLY", exports=exports), handle, indent=2)


if __name__ == "__main__":
    main()
