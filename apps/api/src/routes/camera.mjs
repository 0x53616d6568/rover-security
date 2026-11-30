import { Router } from "express";
import { Readable } from "node:stream";

import { cameraIceServers } from "../lib/cameraIce.mjs";
import { parseCameraSource } from "../lib/camera.mjs";
import {
  assertCameraSessionOwner,
  cameraSessionView,
  claimCameraSession,
  createCameraSession,
  endCameraSession,
  getCameraSession,
  verifyPublisherToken,
} from "../lib/cameraSession.mjs";
import { readSignalMessage } from "../lib/cameraSignal.mjs";
import { ApiError, asyncHandler, readText, send } from "../lib/http.mjs";
import {
  attachSignalClient,
  broadcastPresence,
  broadcastSignal,
  closeSignals,
  signalPresence,
} from "../lib/signalHub.mjs";
import { requireAuth } from "../middleware/auth.mjs";

export const cameraRouter = Router();

const CLAIM_WINDOW_MS = 5 * 60 * 1000;
const CLAIM_MAX_ATTEMPTS = 12;
const SIGNAL_WINDOW_MS = 60 * 1000;
const SIGNAL_MAX_PER_WINDOW = 300;

const claimAttempts = new Map();
const signalCounts = new Map();

/** Brute-force guard for the 6-digit pairing code, keyed by client address. */
function checkClaimAttempt(req) {
  const now = Date.now();
  for (const [key, entry] of claimAttempts) {
    if (entry.resetAt <= now) claimAttempts.delete(key);
  }
  const key = req.ip ?? "unknown";
  const entry = claimAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    claimAttempts.set(key, { count: 1, resetAt: now + CLAIM_WINDOW_MS });
    return true;
  }
  entry.count += 1;
  return entry.count <= CLAIM_MAX_ATTEMPTS;
}

/** Signaling is chatty (ICE trickle); cap it per session to bound abuse. */
function checkSignalRate(sessionId) {
  const now = Date.now();
  const entry = signalCounts.get(sessionId);
  if (!entry || entry.resetAt <= now) {
    signalCounts.set(sessionId, { count: 1, resetAt: now + SIGNAL_WINDOW_MS });
    return true;
  }
  entry.count += 1;
  return entry.count <= SIGNAL_MAX_PER_WINDOW;
}

/** Authenticate the camera device by its single-use publisher token. */
function requirePublisher(req) {
  const session = getCameraSession(req.params.id);
  if (!session) throw new ApiError(404, "Camera session not found.", "camera_session_missing");
  const token = req.get("x-camera-token") ?? req.body?.token;
  if (!verifyPublisherToken(session, token)) {
    throw new ApiError(401, "Camera publisher token is invalid.", "unauthenticated");
  }
  return session;
}

/** Open an SSE signaling stream for one role and keep it alive. */
function openSignalStream(req, res, sessionId, role) {
  // Capacity check happens before any headers are written.
  const detach = attachSignalClient(sessionId, role, res);

  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();
  res.write(": connected\n\n");
  res.write(`event: presence\ndata: ${JSON.stringify(signalPresence(sessionId))}\n\n`);
  broadcastPresence(sessionId);

  const heartbeat = setInterval(() => {
    if (res.writableEnded || res.destroyed) return;
    try {
      res.write(": ping\n\n");
    } catch {
      // Client already gone; the close handler will clean up.
    }
  }, 15_000);
  heartbeat.unref?.();

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearInterval(heartbeat);
    detach();
  };
  req.on("close", cleanup);
  res.on("close", cleanup);
  res.on("error", cleanup);
}

// ---------------------------------------------------------------------------
// Camera device (publisher) endpoints — token auth, no operator account.
// Registered before requireAuth so a phone never needs dashboard credentials.
// ---------------------------------------------------------------------------

cameraRouter.post(
  "/publish/claim",
  asyncHandler(async (req, res) => {
    if (!checkClaimAttempt(req)) {
      throw new ApiError(429, "Too many pairing attempts. Wait a minute.", "rate_limited");
    }
    const code = readText(req.body?.code, { field: "Camera code", min: 6, max: 6 });
    const session = claimCameraSession(code);
    send(res, 200, {
      ok: true,
      sessionId: session.id,
      publisherToken: session.publisherToken,
      expiresAt: session.expiresAt,
      iceServers: cameraIceServers(),
    });
  }),
);

cameraRouter.get("/publish/:id/events", (req, res, next) => {
  try {
    const session = requirePublisher(req);
    openSignalStream(req, res, session.id, "publisher");
  } catch (error) {
    next(error);
  }
});

cameraRouter.post(
  "/publish/:id/signal",
  asyncHandler(async (req, res) => {
    const session = requirePublisher(req);
    if (!checkSignalRate(session.id)) {
      throw new ApiError(429, "Too many signaling messages.", "rate_limited");
    }
    const message = readSignalMessage(req.body?.message);
    broadcastSignal(session.id, "publisher", message);
    send(res, 200, { ok: true });
  }),
);

// ---------------------------------------------------------------------------
// Operator (viewer) endpoints — the signed-in dashboard session.
// ---------------------------------------------------------------------------

cameraRouter.use(requireAuth);

cameraRouter.post(
  "/sessions",
  asyncHandler(async (req, res) => {
    const roverId = req.body?.roverId ? String(req.body.roverId).slice(0, 64) : null;
    const session = createCameraSession({ userId: req.user.id, roverId });
    send(res, 201, {
      ok: true,
      session: cameraSessionView(session),
      iceServers: cameraIceServers(),
    });
  }),
);

cameraRouter.delete(
  "/sessions/:id",
  asyncHandler(async (req, res) => {
    const session = getCameraSession(req.params.id);
    assertCameraSessionOwner(session, req.user);
    endCameraSession(session.id);
    closeSignals(session.id);
    send(res, 200, { ok: true });
  }),
);

cameraRouter.get("/sessions/:id/events", (req, res, next) => {
  try {
    const session = getCameraSession(req.params.id);
    assertCameraSessionOwner(session, req.user);
    openSignalStream(req, res, session.id, "viewer");
  } catch (error) {
    next(error);
  }
});

cameraRouter.post(
  "/sessions/:id/signal",
  asyncHandler(async (req, res) => {
    const session = getCameraSession(req.params.id);
    assertCameraSessionOwner(session, req.user);
    if (!checkSignalRate(session.id)) {
      throw new ApiError(429, "Too many signaling messages.", "rate_limited");
    }
    const message = readSignalMessage(req.body?.message);
    broadcastSignal(session.id, "viewer", message);
    send(res, 200, { ok: true });
  }),
);

// ---------------------------------------------------------------------------
// LAN MJPEG fallback (works when the API runs on the camera's network).
// ---------------------------------------------------------------------------

/**
 * Proxies a LAN MJPEG camera stream (typically an external camera mounted on the
 * robot, e.g. a phone running an MJPEG streamer) from the backend to the dashboard
 * browser. The stream is streamed through so long-lived MJPEG sessions survive;
 * the upstream is aborted when the client goes away.
 */
cameraRouter.get(
  "/stream",
  asyncHandler(async (req, res) => {
    const source = parseCameraSource(req.query.source);

    const controller = new AbortController();
    req.on("close", () => controller.abort());

    let upstream;
    try {
      upstream = await fetch(source, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "user-agent": "roverx-camera-proxy/1.0",
          accept: "multipart/x-mixed-replace",
        },
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      throw new ApiError(502, "Camera stream is unreachable.", "camera_unavailable");
    }

    if (upstream.status < 200 || upstream.status >= 300) {
      throw new ApiError(502, "Camera stream is unavailable.", "camera_unavailable");
    }

    if (!upstream.body) {
      throw new ApiError(502, "Camera stream returned no body.", "camera_unavailable");
    }

    res.status(upstream.status);
    res.setHeader("Content-Type", upstream.headers.get("content-type") ?? "multipart/x-mixed-replace; boundary=frame");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const body = Readable.fromWeb(upstream.body);
    body.on("error", () => controller.abort());
    body.pipe(res);
  }),
);
