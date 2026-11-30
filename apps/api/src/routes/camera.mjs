import { Router } from "express";
import { Readable } from "node:stream";

import { ApiError, asyncHandler } from "../lib/http.mjs";
import { parseCameraSource } from "../lib/camera.mjs";
import { requireAuth } from "../middleware/auth.mjs";

export const cameraRouter = Router();

cameraRouter.use(requireAuth);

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
