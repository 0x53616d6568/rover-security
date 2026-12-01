# Reproduction and developer runbook

All commands below are local/offline after dependencies are installed. They do
not connect to the rover, BLE, MQTT or a broker. Install commands access a package
index. Use PowerShell from the repository root unless a section says otherwise.

## Environment

The simulator and feature extractor use Python 3.10+ standard-library modules.
The full pipeline has been verified with Python 3.11.9 on Windows. Compatible
package availability depends on the Python version in use.

Use the existing project virtual environment explicitly:

```powershell
.\.venv\Scripts\python.exe -m pip install -r security-model\requirements-dev.txt
.\.venv\Scripts\python.exe -m pytest -q security-model\tests
```

If creating a new environment in a new checkout:

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r security-model\requirements-dev.txt
```

Model requirements are `numpy>=1.26,<3`, `scikit-learn>=1.5,<2`, and
`joblib>=1.4,<2`. Development requirements additionally include `pytest>=8,<10`.
Use `security-model/requirements*.txt`, not unrelated root environment exports.
The ranges are not a dependency lock or a claim of testing every version.

For the recorded model artifact, use the documented environment: scikit-learn
1.9.1, NumPy 2.4.6, SciPy 1.17.1 and joblib 1.6.0. The loader requires the exact
scikit-learn version recorded in metadata. Preserve a full environment listing
with an experiment when exact reproduction matters.

## Full baseline and fresh-rule comparison

This creates new directories with a timestamp to avoid overwriting existing runs:

```powershell
Set-Location security-model
$runStamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$baselineRun = "runs\baseline-$runStamp"
$defenseRun = "runs\defense-$runStamp"
..\.venv\Scripts\python.exe -m rover_guard.experiment --output $baselineRun
..\.venv\Scripts\python.exe -m rover_guard.defense_experiment --model "$baselineRun\model.joblib" --output $defenseRun
```

Check the first command's exit status and report before running the second.
Successful runs print `SIMULATED ONLY` and output paths. Both default to 60
seconds per session, not 60 seconds of guaranteed wall-clock execution.

To replay the existing fixed baseline on the documented fresh seed ranges,
from `security-model` use a new output directory:

```powershell
..\.venv\Scripts\python.exe -m rover_guard.defense_experiment --model runs\baseline-seed7\model.joblib --output runs\defense-repeat
```

Repeating the same test seeds is reproduction, not new independent validation.
Changing `--output` alone does not generate a new test set.

## Short smoke run

From `security-model`:

```powershell
..\.venv\Scripts\python.exe -m rover_guard.experiment --duration 8 --output runs\smoke-baseline
..\.venv\Scripts\python.exe -m rover_guard.defense_experiment --duration 8 --model runs\smoke-baseline\model.joblib --output runs\smoke-defense
```

Use fresh names on repeated runs. Eight seconds exercises the pipeline but
does not cover all driving phases. Its model and results must not be confused
with the full baseline. A short comparison can also load a full-duration model;
report exactly which artifact was used.

## Standalone simulation and extraction

From `security-model`, with output names that do not already exist:

```powershell
..\.venv\Scripts\python.exe -m sim.simulate_driving --duration 60 --seed 7 --output data\sim\SIMULATED_normal_example.csv
..\.venv\Scripts\python.exe -m rover_guard.features data\sim\SIMULATED_normal_example.csv --output data\sim\SIMULATED_features_example.csv
```

The default seed-7 normal stream has been verified at 1,196 commands and 1,176
feature windows. The default simulator path without `--output` is
`data/sim/SIMULATED_normal_seed7.csv`. Feature extraction defaults to the input
stem plus `_features.csv`.

## CLI reference

| Module | Arguments |
|---|---|
| `sim.simulate_driving` | `--duration` default 60; `--seed` default 7; optional `--output` |
| `rover_guard.features` | Required input CSV; optional `--output` |
| `rover_guard.experiment` | Required `--output`; `--duration` default 60; `--target-fpr` default .01; `--seed` default 7 |
| `rover_guard.defense_experiment` | Required trusted `--model` and new `--output`; `--duration` default 60 |

Each provides `--help`. Configuration changes beyond these switches use Python
APIs, not undocumented CLI options.

## Python scoring example

Run this code with `security-model` as the working directory:

```python
from rover_guard.features import CommandFrame, WindowFeatureExtractor
from rover_guard.model import AnomalyDetector
from sim.simulate_driving import simulate_driving

detector = AnomalyDetector.load("runs/baseline-seed7/model.joblib")
extractor = WindowFeatureExtractor(detector.config)
windows = []
for row in simulate_driving(3, seed=901, config=detector.config):
    frame = CommandFrame.from_wire(row["timestamp_s"], row["frame"])
    window = extractor.update(frame)
    if window is not None:
        windows.append(window)
scores = detector.score(windows)
flags = scores > detector.threshold
print(len(scores), "offline window scores")
```

This measures raw model flags; it does not implement the safety bypass or command
policy. Use the defense evaluator to compare effective flags:

```python
from rover_guard.defense_experiment import evaluate_defense
from rover_guard.rules import RuleConfig
from sim.simulate_attacks import simulate_attack

observations = evaluate_defense(
    detector, simulate_attack("replay", duration_s=8, seed=903), RuleConfig()
)
print(sum(row["combined_flagged"] for row in observations), "offline alerts")
```

To replay a saved raw session, pass `csv.DictReader(handle)` to
`evaluate_defense`; raw normal rows with empty attack cells are supported.
Always create/reset per-session state. Do not load an untrusted joblib file.

## Tests and validation scope

```powershell
# From the repository root:
.\.venv\Scripts\python.exe -m pytest -q security-model\tests
```

The last verified full result is **100 passed** with `requirements-space.txt`
installed. Without Gradio, the optional app test module is skipped. Cases:

| Suite | Cases including parametrization | Coverage |
|---|---:|---|
| Simulation/features | 30 | Seed reproducibility, slew, phase safety, hand-calculated vectors, warmup, expiry, timing, capacity, CSV/session boundaries |
| Model pipeline | 21 | Injections, normal-only fitting, split leakage, score direction, calibration, schema/finite values, persistence, baseline outputs |
| Rules/defense | 31 | Rule limits, state poisoning, STOP/disarm, rollover/reset, rate history, slew references, malformed input, phone controls, combined metrics/replay |
| Space CSV service | 15 | Feature score equivalence, provenance, session state, safety bypass, upload/schema limits, malformed inputs and CSV downloads |
| Optional Space UI/package | 3 | HTTP app configuration, warmup downloads, bundle hashes and authentication boundary |

Tests establish offline software invariants. They do not establish operational
recall, transport latency or hardware STOP behavior. A tiny model in an end-to-end
test is a test fixture, not the recorded 200-tree baseline.

## Troubleshooting and recovery

| Symptom | Action |
|---|---|
| `No module named rover_guard` | Run module commands from `security-model`; use the explicit project interpreter |
| Missing NumPy/sklearn/joblib/pytest | Install the model-specific requirements with that same interpreter |
| Output path already exists | Inspect the earlier run and choose a fresh directory or CSV name |
| Partial directory after failure | Keep it distinct from verified runs; fix the error and rerun to a new path |
| Artifact version/schema rejection | Restore its recorded environment/schema or train a deliberately new model; do not bypass checks |
| Missing local run artifacts in a fresh checkout | Reproduce them with the run commands; consult the versioned summary for historical results |
| No feature window yet | Supply at least one second of history and two retained arrivals; reset only at a genuine session boundary |
| Decreasing receiver time | Correct timestamp ingestion/session boundaries; do not sort away suspicious traffic silently |
| Feature capacity or nonfinite input error | Inspect the source and preserve the error; offline evaluation intentionally fails instead of reporting a normal score |
| Many phone-style false alarms | This is a measured distribution mismatch; see next steps rather than lowering thresholds against the test set |

## Export all data as CSV or Excel

The reusable export tools read the existing `runs/baseline-seed7` and
`runs/defense-seed7` full-run directories. In a fresh checkout, reproduce those
named runs first using the baseline and defense commands above. These are local
exports; scripts do not upload data or load anything from GitHub.

From `security-model`, export CSV data using the normal model dependencies:

```powershell
..\.venv\Scripts\python.exe tools\export_csv_data.py --output runs\exports\RoverX_all_model_csv
```

The command creates that folder and a sibling `RoverX_all_model_csv.zip` containing:

- `training_matrix.csv`: the exact 14 feature columns in original fitting order.
- `calibration_matrix.csv`: normal calibration features in original order.
- Companion matrix files with session/timestamp provenance.
- Original per-session raw commands and baseline feature CSVs, grouped by split.
- Fresh defense raw commands and reconstructed defense feature CSVs, grouped by scenario.
- Scores, aggregate/session metrics, configuration, a README and a SHA-256 manifest.
- Existing standalone `data/sim/*.csv` examples, when present; these are not extra fitting rows.

For the documented full runs, training/calibration have 9,437 / 4,722 rows.
Defense features were not originally persisted: the exporter reconstructs them
using the recorded configuration and verifies all 39,448 scores against the
existing score CSV. It verifies original-copy hashes and ZIP integrity. Attack
data remains testing-only. Use a fresh output name if the folder/archive exists.
Checks run in ordinary Python mode; do not disable assertions with `python -O`.

Excel export is optional and has a separate dependency file. From the repository
root, install it into the same virtual environment:

```powershell
.\.venv\Scripts\python.exe -m pip install -r security-model\requirements-export.txt
```

Then, from `security-model`:

```powershell
..\.venv\Scripts\python.exe tools\export_excel.py --output runs\exports\excel
..\.venv\Scripts\python.exe tools\validate_excel.py --directory runs\exports\excel
```

This creates four workbooks for fresh simulated sessions, detection results,
baseline sessions, and baseline features. Session sheets have filters, frozen
headers and numeric cells. Colors distinguish injection periods, effective
alerts and safety bypass. The detection workbook includes summaries with explicit
metric units. Validation checks ZIP integrity, source/export row counts, sheet
names, filters, frozen panes and numeric timestamps. The documented runs export
224,548 data rows across four workbooks.

Outputs stay under the ignored `runs/` directory; only the reusable tools and
instructions are versioned. Existing export files are refused rather than
overwritten. A failure can leave a partial output; correct the cause and choose
a new destination. On Windows, open the output folder in File Explorer to copy
the CSVs, ZIP, or workbooks to Downloads or another device.

## Recording future experiments

Retain duration, raw/session provenance, seeds, all feature/rule configurations,
forest parameters, exact dependency versions, model identity, calibration target,
threshold, metric unit, safety handling, and test split identity. Preserve missed
attacks and false positives. Record code revision and actual hardware/transport
details if used; current run reports do not automatically include Git revision
or wall-clock run timestamps. Keep real credentials and sensitive captures out
of Git. Synthetic summary evidence belongs with the documented results; binary
models and generated runs remain local under the ignored `runs/` directory.
