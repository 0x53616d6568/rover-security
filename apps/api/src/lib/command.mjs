// Mirrors apps/web/src/protocol/command.ts so the server can validate and
// fail-closed on frames before they reach the command broker.

export const MAX_FRAME_LENGTH = 64;

export function validateFrame(frame) {
  const text = String(frame ?? "").trim();
  if (!text) throw new Error("Command frame is empty.");
  if (text.length > MAX_FRAME_LENGTH) {
    throw new Error(`Command frame exceeds the ${MAX_FRAME_LENGTH}-byte limit.`);
  }

  const parts = text.split(",");
  if (parts[0] === "WIFI") {
    const ssid = (parts[1] ?? "").trim();
    const password = (parts[2] ?? "").trim();
    if (parts.length !== 3 || !ssid || !password) {
      throw new Error("WiFi frame must be WIFI,<ssid>,<password> with no commas in either value.");
    }
    return { kind: "wifi", ssid };
  }

  if (parts[0] !== "CMD" || parts.length !== 7) {
    throw new Error("Unsupported or malformed command frame.");
  }
  if (parts[1] !== "1") {
    throw new Error("Unsupported command version.");
  }

  const sequence = parseUnsigned(parts[2]);
  const arm = parseUnsigned(parts[3]);
  const forward = parseAxis(parts[4]);
  const turn = parseAxis(parts[5]);
  const stop = parseUnsigned(parts[6]);

  if (
    sequence === null ||
    sequence > 0xffffffff ||
    arm === null ||
    arm > 1 ||
    forward === null ||
    Math.abs(forward) > 1 ||
    turn === null ||
    Math.abs(turn) > 1 ||
    stop === null ||
    stop > 1
  ) {
    throw new Error("Command frame contains out-of-range values.");
  }

  return { kind: "command", sequence, arm: arm === 1, forward, turn, stop: stop === 1 };
}

function parseUnsigned(token) {
  return /^\d+$/.test(token) ? Number(token) : null;
}

function parseAxis(token) {
  if (String(token).trim() === "") return null;
  const value = Number(token);
  return Number.isFinite(value) ? value : null;
}

/** Extract the authoritative ACK from a telemetry frame. Heartbeats are ignored. */
export function parseAck(raw) {
  const text = String(raw ?? "");
  const seq = text.match(/(?:^|;)SEQ=(\d+)(?:;|$)/);
  const event = text.match(/(?:^|;)EVENT=([^;]+)(?:;|$)/);
  if (!seq || !event) return null;
  const name = event[1].trim();
  if (!name || name === "HEARTBEAT") return null;
  return { sequence: Number(seq[1]), event: name };
}
