# Run the model on Hugging Face Spaces

Deployed on 2026-12-01: the private [RoverX Space](https://huggingface.co/spaces/cha3chouti/roverx-guard)
uses browser-based static inference. Sign in as the owning account to access it.
It does not retrain the model or connect a rover to Hugging Face.

## Deployed static version

Hugging Face rejected creation of a CPU Gradio Space with HTTP 402, stating that
this hosting requires a PRO subscription. Its supported static Spaces require no
compute subscription, so the deployment uses `sdk: static`. The optional Gradio
implementation below remains available for local use or an account with suitable
hosting access. No subscription or paid hardware was purchased.

The static version downloads JSON containing the existing 200 fitted trees and
executes inference in a browser worker. Uploaded CSV contents are not transmitted
by the app. Tree splits compare float32 feature values, and leaf depth corrections
and the score denominator are exported from the fitted sklearn estimator. A
1e-12 comparison tolerance avoids rounding-only threshold crossings between
JavaScript and NumPy; the frozen threshold is unchanged. Raw command features,
rule state, malformed-command events and safety bypass are implemented in
`hf_static/engine.js`. Feature matrices receive model-only inference.

Verification matched Python alert decisions on all 4,722 calibration windows and
17,495 commands across seven examples. The largest calibration score difference
was 5.55e-17. The uploaded deployment commit was
`f07e6387ad6f90d1b975cb0a96a698e9c724cc7c`; the API reported `RUNNING`, and remote
HTML/model metadata were fetched and checked. This does not replace real-driver
validation or a complete browser compatibility test.

From `security-model`, reproduce and verify a new static bundle:

```powershell
..\.venv\Scripts\python.exe tools\prepare_hf_static.py --output runs\huggingface\roverx-static-next
..\.venv\Scripts\python.exe tools\verify_hf_static.py --bundle runs\huggingface\roverx-static-next
..\.venv\Scripts\python.exe tools\publish_hf_space.py --sdk static --repo cha3chouti/roverx-guard --bundle runs\huggingface\roverx-static-next
```

Preparation requires the trusted baseline model and model dependencies. Verification
also requires Node.js, the baseline calibration feature CSVs and the Python CSV
service. Publication requires `huggingface_hub`, local Hugging Face authentication
and ownership/access to the destination. Existing output directories are refused.
Only allowlisted static assets, the portable model JSON, manifests and available
synthetic examples are bundled. The pickle itself is not sent to the browser.
People with access to the Space can inspect its exported trees and source code.

The browser preview shows 300 rows and downloads all scored rows. CSVs have the
same 15 MiB / 20,000-row and 1,000-frame-window limits as the server implementation.
Scores and records remain in browser memory until reload or a new analysis.
No Gradio cache or server-side upload storage is used by this deployed version.
The remaining sections describe the optional Gradio/server variant.

## What the Space does

Upload raw command CSVs or 14-feature matrices, inspect summary counts and an
anomaly-score chart, preview 300 scored rows, and download every scored row.
Seven synthetic examples are bundled when the recorded defense run is available:
normal driving, phone-style normal driving and the five attack scenarios.

| Input | Required columns | Behavior |
|---|---|---|
| Raw commands | `timestamp_s,frame` | Causal features, fixed model scores, default rule monitor, STOP/disarm bypass |
| Feature matrix | All 14 `FEATURE_NAMES` | Model scoring only; no reconstruction of rules or safety flags |

Optional `dataset,session_id` columns preserve provenance and separate contiguous
sessions. No simulated labels are invented for uploads. Every session gets fresh
feature/rule state, and interleaved session fragments are rejected. Raw timestamp
values must be finite, nonnegative, nondecreasing receiver arrival times. Invalid
schemas and feature/capacity errors fail the request. Malformed payloads are
recorded as rule events. Extra CSV labels do not enter the numerical vector.

This is inference, not held-out evaluation: uploading training data does not
establish accuracy. Summary counts are alerts rather than attack probabilities
or attack attribution. The model's recorded combined false-alarm rate on simulated
phone-style normal input remains 16.33%. Real-driver validation is still absent.

## Install and test locally

From the repository root:

```powershell
.\.venv\Scripts\python.exe -m pip install -r security-model\requirements-space.txt
.\.venv\Scripts\python.exe -m pytest -q security-model\tests
Set-Location security-model
..\.venv\Scripts\python.exe -m hf_space.app
```

Open the local URL printed by Gradio. No public Gradio share tunnel is enabled.
The local app reads `runs/baseline-seed7/model.joblib`; reproduce the documented
baseline first if it is missing. Local examples come from the recorded defense
run. The app requires no GPU or live broker credentials.

`requirements-space.txt` adds Gradio 6.32.0 and huggingface_hub 1.33.0 to the model
requirements. The deployment package pins the exact locally verified model
dependency versions, including scikit-learn, to preserve artifact compatibility.
Ordinary model tests do not require Gradio; optional app tests skip without it.

## Build a clean deployment bundle

From `security-model`:

```powershell
..\.venv\Scripts\python.exe tools\prepare_hf_space.py
```

This creates an ignored directory and ZIP:

```text
runs/huggingface/roverx-guard-space/
runs/huggingface/roverx-guard-space.zip
```

Use `--output runs\huggingface\another-name` on subsequent builds; existing
destinations are refused. `--model` can select a different trusted compatible
artifact. The packager validates it through `AnomalyDetector.load` before copying.

The bundle contains only an explicit allowlist: the Gradio app, inference service,
necessary `rover_guard` modules, the frozen model, exact package pins, two hash
manifests, a Space README and available synthetic examples. It does not copy
repository secrets, `.git`, `.env`, virtual environments, arbitrary run directories,
real recordings, or export archives. The ZIP has the Space files at its root.

| Bundle file | Purpose |
|---|---|
| `README.md` | Hugging Face YAML configuration: Gradio, SDK 6.32.0, Python 3.11, `app.py` |
| `requirements.txt` | Exact model/UI dependency pins |
| `app.py` | CSV upload, analysis, chart, preview, download, API event |
| `hf_space/` | Bounded CSV inference service |
| `rover_guard/` | Required original model/feature/rule modules |
| `model.joblib` | Existing trusted frozen detector |
| `model_manifest.json` | Model SHA-256, threshold, configuration and metadata |
| `bundle_manifest.json` | SHA-256 for every other bundled file |
| `examples/` | Available simulated raw command examples |

The app checks model identity before loading the pickle. This is an integrity
check, not a sandbox for untrusted pickle or protection against a malicious Space
owner. User uploads are CSV only; users cannot supply executable model artifacts.

## Authenticate and publish

Publishing requires your Hugging Face account and a locally authenticated token
with access to create/update your chosen Space. Never paste the token into chat,
source files, command arguments, or the repository. From the repository root:

```powershell
.\.venv\Scripts\hf.exe auth login
```

Enter credentials only into that local authentication prompt. Then, from
`security-model`, replacing the destination with your account/Space:

```powershell
..\.venv\Scripts\python.exe tools\publish_hf_space.py --repo YOUR_USERNAME/roverx-guard --bundle runs\huggingface\roverx-guard-space
```

New Spaces default to private. Append `--public` only when a public demo is wanted.
The publisher verifies the bundle's hashes and rejects extra/missing files, checks
the authenticated identity, creates a Gradio Space when needed, then uploads the
bundle. An existing Space must already use Gradio and have the requested visibility;
the script does not silently change visibility. Uploading replaces matching files
in that Space, so use a dedicated RoverX Space name.

Alternatively create a Gradio Space in the Hugging Face UI and upload the extracted
bundle contents, preserving directories. Do not upload only the ZIP as a Space
application: the root must contain `README.md`, `app.py`, packages and model files.

An upload success is not a verified running deployment. Open
`https://huggingface.co/spaces/YOUR_USERNAME/roverx-guard`, wait for the build/runtime
to report running, and test a bundled normal and attack example. Confirm that the
downloadable CSV includes all rows and STOP/disarm effective flags remain zero.
Inspect build logs if package installation or app startup fails.

## Runtime behavior and limits

Requests are queued with one analysis callback at a time and at most eight waiting
requests. Each CSV is limited to 15 MiB and 20,000 rows. Feature history has an
additional 1,000-frame cap per active window to bound abusive workloads. These
limits may reject larger recordings or extreme floods; split legitimate uploads
by session. They do not change the frozen threshold or feature definitions.

The chart uses input row number, not invented arrival times for feature matrices.
Unscored warmup rows remain in the CSV and are explicitly marked `model_scored=0`.
Feature-only uploads leave rule, combined and safety fields blank because those
decisions cannot be recovered from features. Raw uploads retain diagnostic model
flags even when safety bypass suppresses effective alerts.

Uploads and results are processed on the Space host using Gradio temporary file
caching and periodic cleanup. This is not durable archival storage. Keep sensitive
rover recordings in private hosting and follow the account's access policy. The
app has no external network data integration, hardware control, MQTT credentials,
authentication of command sources, inference latency guarantee, or enforcement.

## Official hosting references

- [Gradio Spaces](https://huggingface.co/docs/hub/spaces-sdks-gradio)
- [Space README configuration](https://huggingface.co/docs/hub/spaces-config-reference)
- [Space dependencies](https://huggingface.co/docs/hub/spaces-dependencies)
- [Gradio Blocks API](https://www.gradio.app/docs/gradio/blocks)
