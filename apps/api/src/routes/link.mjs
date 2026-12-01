import { Router } from "express";

import { ApiError, asyncHandler, readText, send } from "../lib/http.mjs";
import { validateFrame } from "../lib/command.mjs";
import { requireAuth } from "../middleware/auth.mjs";
import * as mqtt from "../services/mqtt.mjs";

export const linkRouter = Router();

linkRouter.use(requireAuth);

/** Server-Sent Events stream of raw telemetry frames from the telemetry broker. */
linkRouter.get(
  "/stream",
  asyncHandler(async (req, res) => {
    const presenceOnly = req.query.presence === "1" || req.query.presence === "true";
    const state = mqtt.links();
    if (!presenceOnly && !state.telemetry && !state.command) {
      throw new ApiError(503, "Rover link is not configured.", "link_unavailable");
    }
    mqtt.addSseClient(req, res, { presenceOnly });
  }),
);

/** Publish one bounded, validated frame to the command broker. */
linkRouter.post(
  "/command",
  asyncHandler(async (req, res) => {
    const frame = readText(req.body?.frame, {
      field: "Command frame",
      min: 1,
      max: 64,
    });

    let parsed;
    try {
      parsed = validateFrame(frame);
    } catch (error) {
      throw new ApiError(400, error.message, "invalid_frame");
    }

    try {
      const result = await mqtt.publish(frame, parsed);
      send(res, 202, { ok: true, ...result });
    } catch (error) {
      throw new ApiError(503, error.message, "publish_failed");
    }
  }),
);
