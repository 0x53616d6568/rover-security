import { connect } from "mqtt";

import { config } from "../config.mjs";
import { parseAck } from "../lib/command.mjs";

const clients = { telemetry: null, command: null };
const linkState = { telemetry: false, command: false, rover: false };
const sseClients = new Set();
const presenceSseClients = new Set();
const ackWatchers = new Map();
let started = false;
let lastTelemetryAt = 0;
let lastTelemetryFrame = "";
let lastSafetyState = "DISARMED";
let presenceTimer = null;

const TELEMETRY_PRESENCE_MS = 5000;
const SAFETY_STATES = new Set(["BOOT_SAFE", "DISARMED", "MANUAL", "SAFE_STOP", "FAULT"]);

export function commandAckTimeoutFrame(state, sequence, latestFrame = "") {
  const existingFields = String(latestFrame)
    .split(";")
    .filter((field) => {
      const separator = field.indexOf("=");
      if (separator < 0) return false;
      const key = field.slice(0, separator).trim().toUpperCase();
      return key && key !== "STATE" && key !== "EVENT" && key !== "SEQ" && key !== "ACK_SEQ";
    });
  if (existingFields.length === 0) existingFields.push("VALID=0", "AGE_MS=unavailable");
  return [
    ...existingFields,
    `STATE=${state}`,
    "EVENT=COMMAND_ACK_TIMEOUT",
    `ACK_SEQ=${sequence}`,
  ].join(";");
}

function reportedSafetyState(raw) {
  const match = String(raw).match(/(?:^|;)STATE=([^;]+)/);
  const state = match?.[1]?.trim().toUpperCase();
  return state && SAFETY_STATES.has(state) ? state : undefined;
}

function isTelemetryFresh() {
  return lastTelemetryAt > 0 && Date.now() - lastTelemetryAt <= TELEMETRY_PRESENCE_MS;
}

function effectiveRoverPresent() {
  return Boolean(linkState.rover || isTelemetryFresh());
}

function requireUrl(kind) {
  const url = config.mqtt[kind].url;
  if (!url) throw new Error(`${kind} MQTT URL is not configured.`);
  if (!url.startsWith("wss://") && !url.startsWith("ws://")) {
    throw new Error(`${kind} MQTT URL must use wss:// (or ws:// locally).`);
  }
  return url;
}

function createClient(kind) {
  const settings = config.mqtt[kind];
  const client = connect(requireUrl(kind), {
    clientId: `roverx_backend_${kind}_${Math.random().toString(16).slice(2, 8)}`,
    username: settings.user || undefined,
    password: settings.pass || undefined,
    clean: true,
    connectTimeout: 8000,
    reconnectPeriod: 3000,
    keepalive: 30,
  });

  client.on("connect", () => {
    linkState[kind] = true;
    if (kind === "telemetry") {
      // mqtt v5 validates every element of the topic list with `topic.split('/')`,
      // so pass topic strings plus shared options — not {topic, qos} objects.
      client.subscribe(
        [settings.topic, settings.availabilityTopic],
        { qos: 1 },
        (error) => {
          if (error) console.error("[mqtt] telemetry subscribe failed:", error.message);
        },
      );
    }
    emitLinks();
  });

  const goOffline = () => {
    linkState[kind] = false;
    emitLinks();
  };
  client.on("close", goOffline);
  client.on("offline", goOffline);
  client.on("error", (error) => console.error(`[mqtt] ${kind} error:`, error.message));

  if (kind === "telemetry") {
    client.on("message", (topic, payload) => {
      if (topic === settings.availabilityTopic) {
        linkState.rover = payload.toString() === "online";
        emitLinks();
        return;
      }
      if (topic !== settings.topic) return;
      const wasPresent = effectiveRoverPresent();
      lastTelemetryAt = Date.now();
      lastTelemetryFrame = payload.toString();
      broadcastTelemetry(lastTelemetryFrame);
      if (!wasPresent && effectiveRoverPresent()) emitLinks();
    });
  }

  return client;
}

/** Start both long-lived broker connections. Does not block app boot. */
export function start() {
  if (started) return;
  started = true;
  lastTelemetryAt = 0;
  lastTelemetryFrame = "";
  lastSafetyState = "DISARMED";
  for (const kind of ["telemetry", "command"]) {
    try {
      clients[kind] = createClient(kind);
    } catch (error) {
      console.warn(`[mqtt] ${kind} broker not started: ${error.message}`);
    }
  }
  let lastPresence = effectiveRoverPresent();
  presenceTimer = setInterval(() => {
    const next = effectiveRoverPresent();
    if (next !== lastPresence) {
      lastPresence = next;
      emitLinks();
    }
  }, 1000);
  presenceTimer.unref?.();
}

export function links() {
  return { ...linkState, rover: effectiveRoverPresent() };
}

export function isReady() {
  return Boolean(clients.command?.connected);
}

function writeLinks(res) {
  res.write(`event: links\ndata: ${JSON.stringify(links())}\n\n`);
}

function emitLinks() {
  const payload = `event: links\ndata: ${JSON.stringify(links())}\n\n`;
  for (const res of sseClients) res.write(payload);
  for (const res of presenceSseClients) res.write(payload);
}

/** Attach a Server-Sent Events response to the telemetry fan-out. */
export function addSseClient(req, res, options = {}) {
  const presenceOnly = Boolean(options.presenceOnly);
  const target = presenceOnly ? presenceSseClients : sseClients;
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();
  res.write(": connected\n\n");
  writeLinks(res);

  target.add(res);
  const detach = () => target.delete(res);
  req.on("close", detach);
  return detach;
}

/** Publish one validated frame and report delayed ACKs without inventing rover state. */
export function publish(frame, parsed) {
  const client = clients.command;
  if (!client?.connected) {
    throw new Error("Command broker is not connected.");
  }

  return new Promise((resolve, reject) => {
    client.publish(config.mqtt.command.topic, frame, { qos: 1, retain: false }, (error) => {
      if (error) {
        reject(error);
        return;
      }

      if (parsed.kind === "command") {
        const sequence = parsed.sequence;
        const existing = ackWatchers.get(sequence);
        if (existing) clearTimeout(existing);
        const timer = setTimeout(() => {
          ackWatchers.delete(sequence);
          broadcastTelemetry(
            commandAckTimeoutFrame(lastSafetyState, sequence, lastTelemetryFrame),
          );
        }, config.mqtt.ackTimeoutMs);
        timer.unref();
        ackWatchers.set(sequence, timer);
      }

      resolve({ kind: parsed.kind, sequence: parsed.sequence ?? null });
    });
  });
}

/** Fan out a raw telemetry frame and clear any matching ACK watcher. */
export function broadcastTelemetry(raw) {
  const state = reportedSafetyState(raw);
  if (state) lastSafetyState = state;

  const ack = parseAck(raw);
  if (ack) {
    for (const [sequence, timer] of ackWatchers) {
      if (sequence <= ack.sequence) {
        clearTimeout(timer);
        ackWatchers.delete(sequence);
      }
    }
  }

  const chunk = `data: ${String(raw).replace(/\n/g, " ")}\n\n`;
  for (const res of sseClients) {
    res.write(chunk);
  }
}

export function close() {
  started = false;
  if (presenceTimer) clearInterval(presenceTimer);
  presenceTimer = null;
  lastTelemetryAt = 0;
  lastTelemetryFrame = "";
  lastSafetyState = "DISARMED";
  for (const timer of ackWatchers.values()) clearTimeout(timer);
  ackWatchers.clear();
  for (const res of sseClients) res.end();
  sseClients.clear();
  for (const res of presenceSseClients) res.end();
  presenceSseClients.clear();
  for (const kind of ["telemetry", "command"]) {
    clients[kind]?.end(true);
    clients[kind] = null;
    linkState[kind] = false;
  }
  linkState.rover = false;
}
