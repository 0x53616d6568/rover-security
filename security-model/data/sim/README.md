Generated CSV files in this directory are **SIMULATED**, not rover recordings.

`SIMULATED_normal_seed7.csv` contains synthetic normal driving; its companion
`_features.csv` contains derived sliding windows. These generated files are
ignored by Git. Keep future simulated attack streams separate from normal data;
attacks must never enter training or calibration. The offline detector experiment
is run separately with `python -m rover_guard.experiment --output runs\baseline-seed7`
from `security-model`; its raw data, features, model, scores, and report are kept
under that run directory instead of mixed into this directory.
