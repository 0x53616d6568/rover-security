"""Normal-only Isolation Forest fitting and scoring; no command decisions."""

from dataclasses import asdict, dataclass
import math
from pathlib import Path

import joblib
import numpy as np
import sklearn
from sklearn.ensemble import IsolationForest

from .config import GuardConfig
from .features import FEATURE_NAMES, FeatureWindow


@dataclass(frozen=True)
class FeatureSession:
    dataset: str
    session_id: str
    windows: tuple[FeatureWindow, ...]


def session_matrix(sessions, *, normal_only=False):
    sessions = tuple(sessions)
    if not sessions or any(not s.session_id or not s.windows for s in sessions):
        raise ValueError("Each split requires nonempty sessions and feature windows")
    ids = [s.session_id for s in sessions]
    if len(ids) != len(set(ids)):
        raise ValueError("Session IDs must be unique within each split")
    if normal_only and any(s.dataset != "SIMULATED_NORMAL" for s in sessions):
        raise ValueError("Training and calibration require SIMULATED_NORMAL sessions only")
    return feature_matrix([w for s in sessions for w in s.windows])


def feature_matrix(windows):
    windows = tuple(windows)
    if not windows or any(set(w.values) != set(FEATURE_NAMES) for w in windows):
        raise ValueError("Nonempty windows with the exact feature schema are required")
    matrix = np.asarray([w.as_vector() for w in windows], dtype=np.float64)
    # sklearn converts these values to float32 internally.
    if not np.isfinite(matrix).all() or np.any(np.abs(matrix) > np.finfo(np.float32).max):
        raise ValueError("Feature values must be finite and representable as float32")
    return matrix


@dataclass(frozen=True)
class AnomalyDetector:
    estimator: IsolationForest
    threshold: float
    config: GuardConfig
    metadata: dict

    def score(self, windows):
        """Higher = more unusual; these scores are not probabilities."""
        return -self.estimator.score_samples(feature_matrix(windows))

    def flag(self, windows):
        # Strict comparison keeps ties at the calibration threshold unflagged.
        return self.score(windows) > self.threshold

    def save(self, path):
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as handle:
            joblib.dump(dict(schema_version=1, feature_names=FEATURE_NAMES,
                             config=asdict(self.config), threshold=self.threshold,
                             metadata=self.metadata, estimator=self.estimator), handle)

    @classmethod
    def load(cls, path):
        """Load only trusted local artifacts: joblib uses Python pickle."""
        payload = joblib.load(path)
        if payload.get("schema_version") != 1 or tuple(payload.get("feature_names", ())) != FEATURE_NAMES:
            raise ValueError("Incompatible model artifact feature schema")
        if payload["metadata"].get("sklearn_version") != sklearn.__version__:
            raise ValueError("Model artifact requires the same scikit-learn version")
        estimator = payload["estimator"]
        if (not isinstance(estimator, IsolationForest)
                or getattr(estimator, "n_features_in_", None) != len(FEATURE_NAMES)
                or not math.isfinite(payload["threshold"])):
            raise ValueError("Invalid model artifact")
        return cls(estimator, payload["threshold"], GuardConfig(**payload["config"]), payload["metadata"])


def fit_detector(training, calibration, *, config=None, target_fpr=0.01, seed=7, n_estimators=200):
    """Fit normal training only; calibrate an upper quantile on held-out normal.

    Whole sessions must be disjoint. The target is an empirical window-level
    calibration rate, not a guarantee for new sessions or independent trials.
    """
    training, calibration = tuple(training), tuple(calibration)
    if not math.isfinite(target_fpr) or not 0 <= target_fpr < 1:
        raise ValueError("target_fpr must be in [0, 1)")
    train_matrix = session_matrix(training, normal_only=True)
    calibration_matrix = session_matrix(calibration, normal_only=True)
    train_ids = {s.session_id for s in training}
    if train_ids & {s.session_id for s in calibration}:
        raise ValueError("Training and calibration sessions must be disjoint")
    estimator = IsolationForest(n_estimators=n_estimators, contamination="auto",
                               random_state=seed, n_jobs=1)
    estimator.fit(train_matrix)
    scores = -estimator.score_samples(calibration_matrix)
    threshold = float(np.quantile(scores, 1 - target_fpr, method="higher"))
    metadata = dict(sklearn_version=sklearn.__version__, numpy_version=np.__version__,
                    seed=seed, n_estimators=n_estimators, target_fpr=target_fpr,
                    training_sessions=[s.session_id for s in training],
                    calibration_sessions=[s.session_id for s in calibration],
                    training_windows=len(train_matrix), calibration_windows=len(scores),
                    calibration_flag_fraction=float(np.mean(scores > threshold)),
                    constant_training_features=[name for i, name in enumerate(FEATURE_NAMES)
                                                if np.ptp(train_matrix[:, i]) == 0],
                    provenance="SIMULATED_ONLY", score_definition="-IsolationForest.score_samples")
    return AnomalyDetector(estimator, threshold, config or GuardConfig(), metadata)
