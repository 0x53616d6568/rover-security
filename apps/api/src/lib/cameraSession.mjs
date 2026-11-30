import crypto from "node:crypto";

import { ApiError } from "./http.mjs";

/**
 * In-memory pairing sessions for the WebRTC camera.
 *
 * A signed-in operator creates a session and reads out a 6-digit code. The
 * camera device claims the code (no account needed on the phone), receives a
 * publisher token, and can then publish one stream. Sessions are short-lived
 * and single-claim; nothing here is persisted, so a process restart simply
 * requires pairing again.
 */

const PAIR_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 60 * 60 * 1000;
const MAX_SESSIONS_PER_USER = 4;
const MAX_SESSIONS = 200;
const CODE_DIGITS = 6;
const CODE_PATTERN = /^\d{6}$/;

const sessions = new Map();

function prune(now) {
  for (const [id, session] of sessions) {
    if (session.expiresAt <= now) sessions.delete(id);
  }
}

function newId() {
  return crypto.randomBytes(12).toString("base64url");
}

function newToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function newCode() {
  return String(crypto.randomInt(0, 10 ** CODE_DIGITS)).padStart(CODE_DIGITS, "0");
}

function codeInUse(code) {
  // Keep a code reserved for the whole session lifetime, even after it has been
  // claimed, so a new session can never reuse a code an operator still sees.
  for (const session of sessions.values()) {
    if (session.code === code && session.expiresAt > Date.now()) return true;
  }
  return false;
}

/** Create a pairing session owned by one operator. */
export function createCameraSession({ userId, roverId }) {
  const now = Date.now();
  prune(now);

  if (sessions.size >= MAX_SESSIONS) {
    throw new ApiError(503, "Camera service is busy. Try again shortly.", "camera_busy");
  }

  let owned = 0;
  for (const session of sessions.values()) {
    if (session.userId === userId) owned += 1;
  }
  if (owned >= MAX_SESSIONS_PER_USER) {
    throw new ApiError(429, "Too many camera sessions. Close one first.", "camera_busy");
  }

  let code = newCode();
  for (let attempt = 0; codeInUse(code) && attempt < 50; attempt += 1) {
    code = newCode();
  }

  const session = {
    id: newId(),
    code,
    userId,
    roverId: roverId ? String(roverId).slice(0, 64) : null,
    createdAt: now,
    pairExpiresAt: now + PAIR_TTL_MS,
    expiresAt: now + SESSION_TTL_MS,
    publisherToken: null,
    claimedAt: null,
  };
  sessions.set(session.id, session);
  return session;
}

/** Claim a pairing code from the camera device; returns the session or throws. */
export function claimCameraSession(code) {
  const now = Date.now();
  prune(now);

  const normalized = String(code ?? "").trim();
  if (!CODE_PATTERN.test(normalized)) {
    throw new ApiError(400, "Enter the 6-digit camera code.", "validation_error");
  }

  let match = null;
  for (const session of sessions.values()) {
    if (session.code === normalized) {
      match = session;
      break;
    }
  }

  if (!match) throw new ApiError(404, "Camera code not found or expired.", "camera_code_invalid");
  if (match.claimedAt) throw new ApiError(409, "Camera code already used.", "camera_code_used");
  if (match.pairExpiresAt <= now) {
    throw new ApiError(410, "Camera code expired. Generate a new one.", "camera_code_expired");
  }

  match.publisherToken = newToken();
  match.claimedAt = now;
  // A code is single-use: stop it matching immediately after the claim.
  match.pairExpiresAt = now;
  return match;
}

export function getCameraSession(id) {
  prune(Date.now());
  return sessions.get(String(id ?? "")) ?? null;
}

/** Constant-time publisher token check. */
export function verifyPublisherToken(session, token) {
  if (!session?.publisherToken) return false;
  const provided = Buffer.from(String(token ?? ""), "utf8");
  const expected = Buffer.from(session.publisherToken, "utf8");
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(provided, expected);
}

/** Only the owning operator (or a superadmin) may view or end a session. */
export function assertCameraSessionOwner(session, user) {
  if (!session) throw new ApiError(404, "Camera session not found.", "camera_session_missing");
  if (session.userId !== user?.id && user?.role !== "superadmin") {
    throw new ApiError(403, "Camera session belongs to another account.", "forbidden");
  }
}

export function endCameraSession(id) {
  return sessions.delete(String(id ?? ""));
}

/** Public shape: the code is shown to the operator but never the token. */
export function cameraSessionView(session) {
  return {
    id: session.id,
    code: session.code,
    roverId: session.roverId,
    claimed: Boolean(session.claimedAt),
    pairExpiresAt: session.pairExpiresAt,
    expiresAt: session.expiresAt,
  };
}

/** Test hook: drop all sessions between cases. */
export function resetCameraSessionsForTests() {
  sessions.clear();
}
