import { ApiError } from "./http.mjs";

/**
 * Signaling relay for the WebRTC camera.
 *
 * Two roles meet in a room keyed by the camera session id: the dashboard
 * `viewer` and the camera `publisher`. Messages are relayed to the *other*
 * role only, so neither side can address arbitrary clients. Rooms live in
 * memory and disappear with the process.
 */

const MAX_CLIENTS_PER_ROLE = 2;
const rooms = new Map();

function room(sessionId) {
  let existing = rooms.get(sessionId);
  if (!existing) {
    existing = { viewer: new Set(), publisher: new Set() };
    rooms.set(sessionId, existing);
  }
  return existing;
}

function presencePayload(sessionId) {
  return `event: presence\ndata: ${JSON.stringify(signalPresence(sessionId))}\n\n`;
}

/** Write only to a live response; a closed stream must not throw or log noise. */
function safeWrite(res, payload) {
  if (!res || res.writableEnded || res.destroyed) return false;
  try {
    res.write(payload);
    return true;
  } catch {
    return false;
  }
}

/** Register an SSE response; throws before headers are sent if the room is full. */
export function attachSignalClient(sessionId, role, res) {
  const current = room(sessionId);
  const clients = current[role];
  if (clients.size >= MAX_CLIENTS_PER_ROLE) {
    throw new ApiError(429, "Too many camera connections.", "camera_busy");
  }
  clients.add(res);

  return () => {
    clients.delete(res);
    if (current.viewer.size === 0 && current.publisher.size === 0) {
      rooms.delete(sessionId);
      return;
    }
    broadcastPresence(sessionId);
  };
}

export function signalPresence(sessionId) {
  const current = rooms.get(sessionId);
  return {
    viewer: Boolean(current?.viewer.size),
    publisher: Boolean(current?.publisher.size),
  };
}

/** Relay a signal to the opposite role. Returns how many clients received it. */
export function broadcastSignal(sessionId, fromRole, message) {
  const current = rooms.get(sessionId);
  if (!current) return 0;
  const targets = fromRole === "viewer" ? current.publisher : current.viewer;
  if (targets.size === 0) return 0;
  const payload = `event: signal\ndata: ${JSON.stringify(message)}\n\n`;
  let delivered = 0;
  for (const res of targets) {
    if (safeWrite(res, payload)) delivered += 1;
  }
  return delivered;
}

export function broadcastPresence(sessionId) {
  const current = rooms.get(sessionId);
  if (!current) return;
  const payload = presencePayload(sessionId);
  for (const res of current.viewer) safeWrite(res, payload);
  for (const res of current.publisher) safeWrite(res, payload);
}

/** Close every stream in a room, e.g. when the operator ends the session. */
export function closeSignals(sessionId) {
  const current = rooms.get(sessionId);
  if (!current) return;
  for (const res of [...current.viewer, ...current.publisher]) {
    try {
      res.end();
    } catch {
      // The socket may already be gone; nothing to do.
    }
  }
  rooms.delete(sessionId);
}

/** Test hook: drop all rooms between cases. */
export function resetSignalsForTests() {
  rooms.clear();
}
