import { connect } from "mqtt";

import { config } from "../config.mjs";
import { parseAck } from "../lib/command.mjs";

const clients = { telemetry: null, command: null };
const linkState = { telemetry: false, command: false, rover: false };
const sseClients = new Set();
const ackWatchers = new Map();
let started = false;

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
    for (const res of sseClients) writeLinks(res);
  });

  const goOffline = () => {
    linkState[kind] = false;
    for (const res of sseClients) writeLinks(res);
  };
  client.on("close", goOffline);
  client.on("offline", goOffline);
  client.on("error", (error) => console.error(`[mqtt] ${kind} error:`, error.message));

  if (kind === "telemetry") {
    client.on("message", (topic, payload) => {
      if (topic === settings.availabilityTopic) {
        linkState.rover = payload.toString() === "online";
        for (const res of sseClients) writeLinks(res);
        return;
      }
      if (topic !== settings.topic) return;
      broadcastTelemetry(payload.toString());
    });
  }

  return client;
}

/** Start both long-lived broker connections. Does not block app boot. */
export function start() {
  if (started) return;
  started = true;
  for (const kind of ["telemetry", "command"]) {
    try {
      clients[kind] = createClient(kind);
    } catch (error) {
      console.warn(`[mqtt] ${kind} broker not started: ${error.message}`);
    }
  }
}

export function links() {
  return { ...linkState };
}

export function isReady() {
  return Boolean(clients.command?.connected);
}

function writeLinks(res) {
  res.write(`event: links\ndata: ${JSON.stringify(links())}\n\n`);
}

/** Attach a Server-Sent Events response to the telemetry fan-out. */
export function addSseClient(req, res) {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();
  res.write(": connected\n\n");
  writeLinks(res);

  sseClients.add(res);
  const detach = () => sseClients.delete(res);
  req.on("close", detach);
  return detach;
}

/** Publish one validated frame; emit a fail-safe timeout if no ACK arrives. */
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
            `STATE=SAFE_STOP;EVENT=COMMAND_TIMEOUT;SEQ=${sequence};VALID=1;AGE_MS=0`,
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
  const ack = parseAck(raw);
  if (ack && ackWatchers.has(ack.sequence)) {
    const timer = ackWatchers.get(ack.sequence);
    clearTimeout(timer);
    ackWatchers.delete(ack.sequence);
  }

  const chunk = `data: ${String(raw).replace(/\n/g, " ")}\n\n`;
  for (const res of sseClients) {
    res.write(chunk);
  }
}

export function close() {
  started = false;
  for (const timer of ackWatchers.values()) clearTimeout(timer);
  ackWatchers.clear();
  for (const res of sseClients) res.end();
  sseClients.clear();
  for (const kind of ["telemetry", "command"]) {
    clients[kind]?.end(true);
    clients[kind] = null;
    linkState[kind] = false;
  }
  linkState.rover = false;
}
