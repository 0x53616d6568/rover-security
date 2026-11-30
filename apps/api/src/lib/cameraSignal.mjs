import { ApiError } from "./http.mjs";

/**
 * Signaling messages are attacker-controlled JSON that is relayed to the other
 * peer, so only known shapes are accepted and everything is size-bounded. The
 * normalized result drops unknown fields instead of forwarding them.
 */

const SIGNAL_TYPES = new Set(["hello", "offer", "answer", "ice", "bye"]);
const MAX_SIGNAL_BYTES = 24 * 1024;
const MAX_SDP_CHARS = 20_000;
const MAX_CANDIDATE_CHARS = 2_048;

function invalid(message) {
  return new ApiError(400, message, "validation_error");
}

export function readSignalMessage(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw invalid("Signal message must be an object.");
  }

  const type = String(raw.type ?? "");
  if (!SIGNAL_TYPES.has(type)) throw invalid("Unsupported signal type.");

  if (JSON.stringify(raw).length > MAX_SIGNAL_BYTES) {
    throw new ApiError(413, "Signal message is too large.", "validation_error");
  }

  if (type === "offer" || type === "answer") {
    const sdp = raw.sdp;
    if (typeof sdp !== "string" || sdp.length === 0 || sdp.length > MAX_SDP_CHARS) {
      throw invalid("Signal session description is invalid.");
    }
    return { type, sdp };
  }

  if (type === "ice") {
    // `null` candidate is the standard end-of-candidates marker.
    if (raw.candidate === null) return { type, candidate: null };
    const candidate = raw.candidate;
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      throw invalid("ICE candidate is invalid.");
    }
    if (typeof candidate.candidate !== "string" || candidate.candidate.length > MAX_CANDIDATE_CHARS) {
      throw invalid("ICE candidate is invalid.");
    }
    const normalized = { candidate: candidate.candidate };
    if (typeof candidate.sdpMid === "string") normalized.sdpMid = candidate.sdpMid.slice(0, 64);
    if (Number.isInteger(candidate.sdpMLineIndex)) normalized.sdpMLineIndex = candidate.sdpMLineIndex;
    if (typeof candidate.usernameFragment === "string") {
      normalized.usernameFragment = candidate.usernameFragment.slice(0, 256);
    }
    return { type, candidate: normalized };
  }

  return { type };
}
