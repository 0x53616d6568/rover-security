---
title: RoverX Command Anomaly Lab
emoji: 🛡️
colorFrom: blue
colorTo: green
sdk: static
app_file: index.html
pinned: false
---

# RoverX Command Anomaly Lab

The frozen 200-tree Isolation Forest runs directly in your browser, with no paid
compute server, external runtime library, or rover connection. Upload a raw-command
CSV or 14-feature matrix, try a synthetic example, and download scored rows.
Uploaded data is processed in a browser worker; the app does not upload it to a server.

The portable JSON contains the existing fitted tree thresholds, float32 feature
comparison semantics, per-leaf depth corrections, frozen threshold and configuration.
It is exported from the trusted local model; no training is done in the browser.
Scores use double precision and a 1e-12 threshold-comparison tolerance to avoid
rounding-only boundary alerts between JavaScript and NumPy. They are not probabilities.

The model was trained only on simulated normal driving. Recorded combined false
alarms on simulated phone-style normal commands were 16.33%. This is research
analysis, not validated live security enforcement. Raw input gets rules and safety
bypass; feature matrices receive model-only scoring. Limits: 15 MiB, 20,000 rows,
and 1,000 commands in a feature window. Sources and samples are hosted by this
Space and visible to people allowed to access it. Never include credentials.
