"""SIMULATED normal control: 150 ms cadence, three-decimal axes, abrupt intent."""

from dataclasses import replace
import random

from rover_guard.config import GuardConfig
from .simulate_driving import simulate_driving


def simulate_phone_control(duration_s=60.0, seed=475, config=None):
    """A normal-control stress test, not a recording or full app emulator.

    The app has a 150 ms armed-session cadence and sends neutral immediately on
    joystick release, with no axis slew limiter. This hypothesis uses that cadence,
    quantized axis steps, and the existing phase template. Neutral-release writes,
    BLE queueing, packet loss, and actual human behavior are not reproduced.
    """
    cfg = replace(config or GuardConfig(), sample_rate_hz=1 / .15, timing_jitter_std_s=0)
    targets = {"disarmed": (0, 0), "straight": (.55, 0), "left_turn": (.35, -.55),
               "pause": (0, 0), "right_turn": (.4, .55), "brake": (0, 0),
               "reverse": (-.3, 0), "stop": (0, 0)}
    rng = random.Random(seed)
    phase = None
    next_change = 0.0
    for source in simulate_driving(duration_s, seed, cfg):
        row = dict(source)
        if row["phase"] != phase or row["timestamp_s"] >= next_change:
            phase = row["phase"]
            forward, turn = targets[phase]
            forward = round(forward * rng.uniform(.8, 1.2), 3)
            turn = round(turn * rng.uniform(.8, 1.2), 3)
            next_change = row["timestamp_s"] + 2
        row.update(session_id=f"SIMULATED-phone-style-seed-{seed}", fwd=forward, turn=turn)
        row["frame"] = f"CMD,1,{row['seq']},{row['arm']},{forward:.3f},{turn:.3f},{row['stop']}"
        yield row
