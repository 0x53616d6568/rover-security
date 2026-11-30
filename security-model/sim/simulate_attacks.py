"""Offline synthetic injections only; no transport or rover access."""

import math

from .simulate_driving import simulate_driving


ATTACK_KINDS = ("throttle_reversal", "steering_flutter", "flood", "replay", "sequence_jump")
ATTACK_FIELDS = ("attack_kind", "attack_active")


def simulate_attack(kind, duration_s=60.0, seed=301, config=None, onset_s=5.0):
    """Start with normal driving, then inject one labeled scenario.

    Flood inserts nine extra arrivals per original interval. Replay cycles the
    last second of pre-injection payloads. Sequence jump adds a fixed offset,
    creating one discontinuity rather than an artificially repeated jump.
    STOP payloads remain intact. Labels describe injected traffic, not decisions.
    """
    if kind not in ATTACK_KINDS:
        raise ValueError(f"Unknown attack kind: {kind}")
    if not math.isfinite(onset_s) or not 1 <= onset_s < duration_s:
        raise ValueError("onset_s must be finite, >= 1 and less than duration_s")
    rows = list(simulate_driving(duration_s, seed, config))
    history = [r for r in rows if onset_s - 1 <= r["timestamp_s"] < onset_s]
    if not history:
        raise ValueError("Replay history requires pre-injection arrivals")
    injected_index = 0
    sequence = 0
    for index, source in enumerate(rows):
        active = source["timestamp_s"] >= onset_s
        copies = 10 if active and kind == "flood" and index + 1 < len(rows) else 1
        for copy in range(copies):
            row = dict(source)
            if copies > 1:
                gap = rows[index + 1]["timestamp_s"] - source["timestamp_s"]
                row["timestamp_s"] = round(source["timestamp_s"] + copy * gap / copies, 9)
            if kind == "flood":
                row["seq"] = sequence
            if active:
                if kind == "throttle_reversal" and row["arm"] and not row["stop"]:
                    row["fwd"] = 1.0 if injected_index % 2 else -1.0
                elif kind == "steering_flutter" and row["arm"] and not row["stop"]:
                    row["turn"] = 1.0 if injected_index % 2 else -1.0
                elif kind == "replay" and not row["stop"]:
                    replay = history[injected_index % len(history)]
                    for field in ("ver", "seq", "arm", "fwd", "turn", "stop"):
                        row[field] = replay[field]
                elif kind == "sequence_jump":
                    row["seq"] += 1_000_000
                injected_index += 1
            row.update(dataset="SIMULATED_ATTACK",
                       session_id=f"SIMULATED-{kind}-seed-{seed}",
                       attack_kind=kind, attack_active=int(active))
            row["frame"] = (f"CMD,{row['ver']},{row['seq']},{row['arm']},"
                            f"{row['fwd']:.6f},{row['turn']:.6f},{row['stop']}")
            yield row
            sequence += 1
