"""RoverX Gradio Space: fixed-model CSV analysis, with no rover connection."""

from functools import lru_cache
import csv
import hashlib
import json
import os
from pathlib import Path
import tempfile

import gradio as gr
from gradio.processing_utils import save_bytes_to_cache
import pandas as pd

from hf_space.service import analyze_csv, results_csv
from rover_guard.model import AnomalyDetector


ROOT = Path(__file__).resolve().parent
MODEL_PATH = ROOT / "model.joblib"
if not MODEL_PATH.exists():
    MODEL_PATH = ROOT.parent / "runs/baseline-seed7/model.joblib"
EXAMPLES = ROOT / "examples"
if not EXAMPLES.exists():
    EXAMPLES = ROOT.parent / "runs/defense-seed7/raw"


@lru_cache(maxsize=1)
def load_detector():
    manifest_path = ROOT / "model_manifest.json"
    if manifest_path.exists():
        expected = json.loads(manifest_path.read_text())["sha256"]
        if hashlib.sha256(MODEL_PATH.read_bytes()).hexdigest() != expected:
            raise ValueError("Bundled model does not match its verified manifest")
    return AnomalyDetector.load(MODEL_PATH)


def score_file(path):
    if not path:
        raise gr.Error("Choose a CSV file or select an example first.")
    try:
        summary, predictions = analyze_csv(path, load_detector())
    except (ValueError, OSError, csv.Error) as exc:
        raise gr.Error(str(exc)) from exc
    cache = os.environ.get("GRADIO_TEMP_DIR", str(Path(tempfile.gettempdir()) / "gradio"))
    output = save_bytes_to_cache(results_csv(predictions).encode("utf-8-sig"),
                                 "roverx_scores.csv", cache_dir=cache)
    preview = pd.DataFrame(predictions[:300])
    chart = pd.DataFrame([dict(row=p["row"], score=p["model_score"], threshold=summary["threshold"])
                          for p in predictions if p["model_scored"]],
                         columns=["row", "score", "threshold"])
    return summary, preview, chart, str(output)


def create_app():
    with gr.Blocks(title="RoverX Command Anomaly Lab", analytics_enabled=False,
                   delete_cache=(3600, 3600)) as demo:
        gr.Markdown("# RoverX · Command Anomaly Lab\n"
                    "Upload rover command data to inspect the frozen Isolation Forest and experimental rules. "
                    "This app analyzes files and does not connect to or control a rover.")
        gr.Markdown("**Research baseline:** trained on simulated normal driving only. "
                    "The recorded phone-style normal false-alarm rate was **16.33%** for the combined system. "
                    "Scores are not attack probabilities.")
        upload = gr.File(label="CSV: raw commands or 14-feature matrix", file_types=[".csv"], type="filepath")
        gr.Markdown("Raw input needs `timestamp_s,frame`; optional `dataset,session_id` preserve session boundaries. "
                    "Feature CSVs need all 14 named columns and provide model-only analysis: rules and STOP bypass "
                    "cannot be recovered from features. Limits: 15 MiB, 20,000 rows, 1,000 commands per feature window. "
                    "Uploads are processed on this Space's server; use synthetic examples for public demos.")
        run = gr.Button("Analyze CSV", variant="primary")
        summary = gr.JSON(label="Analysis summary")
        chart = gr.LinePlot(x="row", y="score", title="Anomaly score by input row", height=280)
        preview = gr.Dataframe(label="Scored rows · first 300 shown", interactive=False)
        download = gr.File(label="Download all scored rows as CSV")
        examples = sorted(EXAMPLES.glob("SIMULATED-*-seed-501.csv"))
        examples += [p for p in (EXAMPLES / "SIMULATED-seed-401.csv",
                                 EXAMPLES / "SIMULATED-phone-style-seed-475.csv") if p.exists()]
        if examples:
            gr.Examples([[str(p)] for p in examples], inputs=upload, label="Try normal driving or a simulated attack")
        run.click(score_file, inputs=upload, outputs=[summary, preview, chart, download],
                  api_name="analyze_csv", concurrency_limit=1)
    return demo


if __name__ == "__main__":
    create_app().queue(max_size=8).launch(max_file_size="15mb", share=False,
                                         server_name=os.environ.get("GRADIO_SERVER_NAME",
                                                                    "0.0.0.0" if os.environ.get("SPACE_ID") else "127.0.0.1"))
