"""Stateful experimental rules for offline shadow evaluation, with no transport."""

from collections import deque
from dataclasses import dataclass
import math

from .features import CommandFrame


@dataclass(frozen=True)
class RuleConfig:
    expected_version: int = 1
    max_sequence_step: int = 1000
    rate_window_s: float = 1.0
    max_frames_per_window: int = 60
    max_throttle_slew_per_s: float = 3.0
    max_steering_slew_per_s: float = 4.0
    axis_tolerance: float = 2e-6

    def __post_init__(self):
        for name in ("expected_version", "max_sequence_step", "max_frames_per_window"):
            value = getattr(self, name)
            if type(value) is not int or value < 1:
                raise ValueError(f"{name} must be a positive integer")
        if self.max_sequence_step > 0xFFFFFFFF:
            raise ValueError("max_sequence_step must fit an unsigned 32-bit field")
        for name in ("rate_window_s", "max_throttle_slew_per_s", "max_steering_slew_per_s"):
            value = getattr(self, name)
            if not math.isfinite(value) or value <= 0:
                raise ValueError(f"{name} must be finite and positive")
        if not math.isfinite(self.axis_tolerance) or self.axis_tolerance < 0:
            raise ValueError("axis_tolerance must be finite and nonnegative")


@dataclass(frozen=True)
class RuleObservation:
    timestamp_s: float
    reasons: tuple[str, ...]
    safety_bypass: bool = False
    effective_axes: tuple[float, float] | None = None

    @property
    def flagged(self):
        return bool(self.reasons)


class RuleMonitor:
    """Simulate rule state without forwarding, dropping, or actuating commands.

    Sequence state advances on structurally valid, acceptable sequence steps,
    even if rate/slew checks flag the command. Invalid jumps cannot rebase it.
    Slew references the last command that passed all rules (or a safety command).
    A first frame establishes sequence/axis state; authentication is out of scope.
    Reset only at a trusted new session, never in response to a rejected frame.
    """

    def __init__(self, config=None):
        self.config = config or RuleConfig()
        self.reset()

    def reset(self):
        self._arrivals = deque(maxlen=self.config.max_frames_per_window + 1)
        self._last_arrival = None
        self._sequence_high_water = None
        self._last_motion = None

    @property
    def sequence_high_water(self):
        return self._sequence_high_water

    def _record_arrival(self, timestamp_s):
        if not math.isfinite(timestamp_s) or timestamp_s < 0:
            raise ValueError("Receiver timestamp must be finite and nonnegative")
        if self._last_arrival is not None and timestamp_s < self._last_arrival:
            raise ValueError("Receiver timestamps must be nondecreasing; reset for a new session")
        cutoff = timestamp_s - self.config.rate_window_s
        while self._arrivals and self._arrivals[0] < cutoff:
            self._arrivals.popleft()
        # Only the most recent limit+1 arrivals are needed to decide overload.
        self._arrivals.append(timestamp_s)
        self._last_arrival = timestamp_s
        return len(self._arrivals) > self.config.max_frames_per_window

    def observe_wire(self, timestamp_s, wire):
        flooded = self._record_arrival(timestamp_s)
        try:
            frame = CommandFrame.from_wire(timestamp_s, wire)
        except ValueError:
            reasons = ("malformed_frame", "rate_limit") if flooded else ("malformed_frame",)
            return RuleObservation(timestamp_s, reasons)
        return self._assess(frame, flooded)

    def observe(self, frame):
        return self._assess(frame, self._record_arrival(frame.timestamp_s))

    def _assess(self, frame, flooded):
        cfg = self.config
        sequence_reason = None
        if self._sequence_high_water is not None:
            step = frame.seq - self._sequence_high_water
            if step <= 0:
                sequence_reason = "sequence_replay"
            elif step > cfg.max_sequence_step:
                sequence_reason = "sequence_jump"
        version_ok = frame.ver == cfg.expected_version
        axes_ok = -1 <= frame.fwd <= 1 and -1 <= frame.turn <= 1
        if frame.stop or not frame.arm:
            # A decoded safety command bypasses all anomaly flags. Zero axes
            # represent its safe meaning; the unusual wire payload is not sent.
            if version_ok and sequence_reason is None:
                self._sequence_high_water = frame.seq
            self._last_motion = (frame.timestamp_s, 0.0, 0.0)
            return RuleObservation(frame.timestamp_s, (), True, (0.0, 0.0))

        reasons = []
        if not version_ok:
            reasons.append("version")
        if not axes_ok:
            reasons.append("axis_range")
        if sequence_reason:
            reasons.append(sequence_reason)
        if flooded:
            reasons.append("rate_limit")
        if self._last_motion is not None:
            previous_time, previous_fwd, previous_turn = self._last_motion
            dt = frame.timestamp_s - previous_time
            if abs(frame.fwd - previous_fwd) > cfg.max_throttle_slew_per_s * dt + cfg.axis_tolerance:
                reasons.append("throttle_slew")
            if abs(frame.turn - previous_turn) > cfg.max_steering_slew_per_s * dt + cfg.axis_tolerance:
                reasons.append("steering_slew")
        if version_ok and axes_ok and sequence_reason is None:
            self._sequence_high_water = frame.seq
        if not reasons:
            self._last_motion = (frame.timestamp_s, frame.fwd, frame.turn)
        return RuleObservation(frame.timestamp_s, tuple(reasons),
                               effective_axes=(frame.fwd, frame.turn) if not reasons else None)
