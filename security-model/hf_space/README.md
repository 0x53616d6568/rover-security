---
title: RoverX Command Anomaly Lab
emoji: 🛡️
colorFrom: blue
colorTo: green
sdk: gradio
sdk_version: 6.32.0
python_version: "3.11"
app_file: app.py
pinned: false
---

# RoverX Command Anomaly Lab

Run the frozen RoverX Isolation Forest on CSV files, compare raw-command alerts
with experimental rules, and download all scored rows. This is a CPU application;
no GPU or rover connection is required.

The model was trained only on simulated normal driving. It has no real-driver
validation. The recorded combined false-alarm rate on simulated phone-style
normal commands is **16.33%**. Scores are not probabilities, and alert counts are
not classification accuracy. This Space does not control or protect a live rover.

## Inputs

- Raw CSV: `timestamp_s,frame`, optionally `dataset,session_id`. Timestamps must
  represent nondecreasing receiver arrival time within each contiguous session.
  Each session gets independent feature and rule state. Raw payload is authoritative.
- Feature CSV: all 14 `FEATURE_NAMES` columns, with optional provenance columns.
  This gives model-only inference; rule state and STOP/disarm flags cannot be
  reconstructed from window features.

For raw input, STOP/disarm suppress effective model/rule alerts while retaining
diagnostic scores. Malformed payloads appear as rule events. Invalid times,
schemas, interleaved sessions, nonfinite features and capacity limits produce
an error instead of a normal prediction. Labels never enter numerical features.

Limits: 15 MiB per upload, 20,000 rows, and 1,000 retained commands per feature
window. The UI previews 300 rows; the downloadable CSV includes all input rows.
The score chart uses input row number, including unscored warmup positions.

Uploads and outputs are handled on the Space server, using Gradio temporary
file caching with periodic cache cleanup. This is not an archival data store.
Use synthetic examples for a public demo, and private hosting for sensitive
recordings. Do not upload credentials or pickled models. Only the operator's
bundled trusted `model.joblib` is loaded, with a SHA-256 identity check before
deserialization. The hash is not protection against an untrusted Space owner.

## Reproduce or deploy

This README is copied to the root of a prepared Hugging Face Space. In the source
repository, see `security-model/docs/hugging-face.md` for preparation, local
testing, authenticated upload, dependency pins and limitations.
