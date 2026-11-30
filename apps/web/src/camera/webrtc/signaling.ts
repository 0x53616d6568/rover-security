/**
 * Signaling client for the WebRTC camera.
 *
 * The dashboard (viewer) and the phone (publisher) exchange SDP and ICE over
 * two long-lived SSE streams, with POSTs for the messages they send. Both use
 * `fetch` rather than `EventSource` so the publisher token travels in a header
 * instead of a URL that ends up in logs.
 */

const BASE = "/api/camera";

export interface CameraSessionInfo {
  id: string;
  code: string;
  roverId: string | null;
  claimed: boolean;
  pairExpiresAt: number;
  expiresAt: number;
}

export interface CreatedCameraSession {
  session: CameraSessionInfo;
  iceServers: RTCIceServer[];
}

export interface ClaimedCameraSession {
  sessionId: string;
  publisherToken: string;
  iceServers: RTCIceServer[];
  expiresAt: number;
}

export type SignalMessage =
  | { type: "hello" }
  | { type: "bye" }
  | { type: "offer"; sdp: string }
  | { type: "answer"; sdp: string }
  | { type: "ice"; candidate: RTCIceCandidateInit | null };

export interface CameraPresence {
  viewer: boolean;
  publisher: boolean;
}

async function readError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body?.error === "string" && body.error) return body.error;
  } catch {
    // Body was not JSON; fall through to the status message.
  }
  return `Camera request failed (${response.status}).`;
}

async function postJson<T>(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(await readError(response));
  return (await response.json()) as T;
}

/** Operator side: open a pairing session and get a code to read out. */
export async function createCameraSession(): Promise<CreatedCameraSession> {
  const data = await postJson<{ session: CameraSessionInfo; iceServers?: RTCIceServer[] }>(
    `${BASE}/sessions`,
    {},
  );
  return { session: data.session, iceServers: data.iceServers ?? [] };
}

export async function endCameraSession(sessionId: string): Promise<void> {
  const response = await fetch(`${BASE}/sessions/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
    credentials: "same-origin",
  });
  if (!response.ok && response.status !== 404) throw new Error(await readError(response));
}

/** Camera side: claim the code and receive a publisher token. */
export async function claimCameraSession(code: string): Promise<ClaimedCameraSession> {
  const data = await postJson<{
    sessionId: string;
    publisherToken: string;
    iceServers?: RTCIceServer[];
    expiresAt: number;
  }>(`${BASE}/publish/claim`, { code });
  return {
    sessionId: data.sessionId,
    publisherToken: data.publisherToken,
    iceServers: data.iceServers ?? [],
    expiresAt: data.expiresAt,
  };
}

export async function sendViewerSignal(sessionId: string, message: SignalMessage): Promise<void> {
  await postJson(`${BASE}/sessions/${encodeURIComponent(sessionId)}/signal`, { message });
}

export async function sendPublisherSignal(
  sessionId: string,
  token: string,
  message: SignalMessage,
): Promise<void> {
  await postJson(
    `${BASE}/publish/${encodeURIComponent(sessionId)}/signal`,
    { message },
    { "x-camera-token": token },
  );
}

export interface ParsedSseEvent {
  event: string;
  data: string;
}

/** Parse one SSE block (the text between blank lines). Comments yield null. */
export function parseSseChunk(chunk: string): ParsedSseEvent | null {
  let event = "message";
  const data: string[] = [];

  for (const rawLine of chunk.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (!line || line.startsWith(":")) continue;

    const separator = line.indexOf(":");
    const field = separator === -1 ? line : line.slice(0, separator);
    const value = separator === -1 ? "" : line.slice(separator + 1).replace(/^ /, "");

    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }

  if (data.length === 0) return null;
  return { event, data: data.join("\n") };
}

export interface SignalStreamHandlers {
  onSignal?: (message: SignalMessage) => void;
  onPresence?: (presence: CameraPresence) => void;
}

function dispatch(parsed: ParsedSseEvent, handlers: SignalStreamHandlers): void {
  let payload: unknown;
  try {
    payload = JSON.parse(parsed.data);
  } catch {
    return;
  }
  if (parsed.event === "signal" && handlers.onSignal) {
    handlers.onSignal(payload as SignalMessage);
  } else if (parsed.event === "presence" && handlers.onPresence) {
    handlers.onPresence(payload as CameraPresence);
  }
}

export interface SignalStreamOptions {
  sessionId: string;
  role: "viewer" | "publisher";
  token?: string;
  handlers: SignalStreamHandlers;
  signal: AbortSignal;
}

/** Read a signaling stream until the abort signal fires or the server ends it. */
export async function openSignalStream({
  sessionId,
  role,
  token,
  handlers,
  signal,
}: SignalStreamOptions): Promise<void> {
  const path =
    role === "viewer"
      ? `${BASE}/sessions/${encodeURIComponent(sessionId)}/events`
      : `${BASE}/publish/${encodeURIComponent(sessionId)}/events`;

  const response = await fetch(path, {
    credentials: "same-origin",
    headers: token ? { "x-camera-token": token } : undefined,
    signal,
  });

  if (!response.ok) throw new Error(await readError(response));
  if (!response.body) throw new Error("Camera signaling stream is unavailable.");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const chunk = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const parsed = parseSseChunk(chunk);
        if (parsed) dispatch(parsed, handlers);
        boundary = buffer.indexOf("\n\n");
      }
    }
  } finally {
    reader.releaseLock();
  }
}
