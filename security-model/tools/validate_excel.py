"""Verify workbook archives, worksheet row counts, filters, and numeric values."""

import argparse
import csv
import json
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from openpyxl import load_workbook


ROOT = Path(__file__).resolve().parents[1] / "runs"
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--directory", type=Path, default=ROOT / "exports",
                    help="Excel export folder containing export_manifest.json")
HERE = parser.parse_args().directory.resolve()
manifest = json.loads((HERE / "export_manifest.json").read_text())
total = 0
for export in manifest["exports"]:
    path = HERE / export["file"]
    book = load_workbook(path, read_only=True, data_only=True)
    assert book.sheetnames == ["READ_ME", *[s["sheet"] for s in export["sheets"]]]
    with ZipFile(path) as archive:
        assert archive.testzip() is None
        for number, entry in enumerate(export["sheets"], 2):
            if entry["source"] != "report aggregates":
                with (ROOT / entry["source"]).open(newline="", encoding="utf-8") as handle:
                    assert sum(1 for _ in csv.DictReader(handle)) == entry["rows"]
            count = 0
            has_filter = False
            has_freeze = False
            with archive.open(f"xl/worksheets/sheet{number}.xml") as handle:
                for _, element in ET.iterparse(handle, events=("end",)):
                    tag = element.tag.rsplit("}", 1)[-1]
                    if tag == "row":
                        count += 1
                    if tag == "autoFilter":
                        has_filter = True
                    if tag == "pane":
                        has_freeze = element.attrib.get("state") == "frozen"
                    element.clear()
            assert count == entry["rows"] + 1, (path.name, entry["sheet"], count)
            assert has_filter and has_freeze
            if entry["source"] != "report aggregates":
                sample = book[entry["sheet"]].iter_rows(values_only=True)
                header = next(sample)
                first = next(sample)
                assert isinstance(first[header.index("timestamp_s")], (float, int))
            total += entry["rows"]
    book.close()
    print(f"Verified {path.name}", flush=True)
print(f"Verified {len(manifest['exports'])} workbooks and {total:,} exported data rows")
