import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useWebRtcViewer } from "./useWebRtcViewer";

function encodeLatin1(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i += 1) bytes[i] = value.charCodeAt(i) & 0xff;
  return bytes;
}

/** An SSE body whose reads resolve only when the test pushes a block. */
function controlledStream() {
  const queue: Uint8Array[] = [];
  let pending: ((result: { done: boolean; value?: Uint8Array }) => void) | null = null;
  let closed = false;

  const reader = {
    read() {
      if (queue.length > 0) return Promise.resolve({ done: false, value: queue.shift()! });
      if (closed) return Promise.resolve({ done: true, value: undefined });
      return new Promise<{ done: boolean; value?: Uint8Array }>((resolve) => {
        pending = resolve;
      });
    },
    releaseLock: () => undefined,
  };

  return {
    reader,
    push(block: string) {
      const bytes = encodeLatin1(block);
      if (pending) {
        const resolve = pending;
        pending = null;
        resolve({ done: false, value: bytes });
      } else {
        queue.push(bytes);
      }
    },
    close() {
      closed = true;
      if (pending) {
        const resolve = pending;
        pending = null;
        resolve({ done: true, value: undefined });
      }
    },
  };
}

interface RecordedCall {
  url: string;
  method: string;
  body: unknown;
}

function signalBody(call: RecordedCall): { type?: string } | undefined {
  const body = call.body as { message?: { type?: string } } | undefined;
  return body?.message;
}

function installFetch(sse: ReturnType<typeof controlledStream>, overrides: Record<string, Response> = {}) {
  const calls: RecordedCall[] = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({
      url,
      method,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });

    for (const [key, response] of Object.entries(overrides)) {
      if (url.includes(key)) return response;
    }

    if (url === "/api/camera/sessions" && method === "POST") {
      return {
        ok: true,
        status: 201,
        json: async () => ({
          session: {
            id: "s1",
            code: "123456",
            roverId: null,
            claimed: false,
            pairExpiresAt: Date.now() + 600_000,
            expiresAt: Date.now() + 3_600_000,
          },
          iceServers: [{ urls: "stun:stun.example.org" }],
        }),
      } as unknown as Response;
    }

    if (url === "/api/camera/sessions/s1/events") {
      return {
        ok: true,
        status: 200,
        body: { getReader: () => sse.reader },
      } as unknown as Response;
    }

    if (url.endsWith("/signal")) {
      return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response;
    }

    if (url === "/api/camera/sessions/s1" && method === "DELETE") {
      return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response;
    }

    return { ok: false, status: 404, json: async () => ({ error: "unexpected" }) } as unknown as Response;
  });

  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

class FakePeer {
  static last: FakePeer | null = null;

  config: RTCConfiguration;
  signalingState = "stable";
  remoteDescription: unknown = null;
  localDescription: unknown = null;
  connectionState = "new";
  ontrack: ((event: unknown) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  onicecandidate: ((event: unknown) => void) | null = null;
  closed = false;
  addIceCandidate = vi.fn(async () => undefined);

  constructor(config: RTCConfiguration) {
    this.config = config;
    FakePeer.last = this;
  }

  async setRemoteDescription(description: unknown) {
    this.remoteDescription = description;
    this.signalingState = "stable";
  }

  async createAnswer() {
    return { type: "answer", sdp: "answer-sdp" };
  }

  async setLocalDescription(description: unknown) {
    this.localDescription = description;
    this.signalingState = "stable";
  }

  close() {
    this.closed = true;
    this.connectionState = "closed";
  }
}

beforeEach(() => {
  FakePeer.last = null;
  vi.stubGlobal("RTCPeerConnection", FakePeer);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useWebRtcViewer", () => {
  it("creates a session, answers the offer, and goes live", async () => {
    const sse = controlledStream();
    const calls = installFetch(sse);
    const media = { id: "remote-stream" } as unknown as MediaStream;

    const { result } = renderHook(() => useWebRtcViewer());

    await act(async () => {
      await result.current.start();
    });

    expect(result.current.status).toBe("waiting");
    expect(result.current.session?.code).toBe("123456");

    const peer = FakePeer.last!;
    expect(peer.config.iceServers).toEqual([{ urls: "stun:stun.example.org" }]);

    // The phone joins; the dashboard asks it for an offer.
    await act(async () => {
      sse.push('event: presence\ndata: {"viewer":false,"publisher":true}\n\n');
    });
    await waitFor(() => {
      expect(calls.some((call) => signalBody(call)?.type === "hello")).toBe(true);
    });

    // The phone offers; the dashboard answers.
    await act(async () => {
      sse.push('event: signal\ndata: {"type":"offer","sdp":"offer-sdp"}\n\n');
    });
    await waitFor(() => {
      expect(calls.some((call) => signalBody(call)?.type === "answer")).toBe(true);
    });
    expect(peer.remoteDescription).toEqual({ type: "offer", sdp: "offer-sdp" });
    expect(result.current.status).toBe("connecting");

    // Media arrives.
    act(() => {
      peer.ontrack?.({ streams: [media] });
    });
    expect(result.current.status).toBe("live");
    expect(result.current.stream).toBe(media);

    act(() => {
      result.current.stop();
    });
    expect(result.current.status).toBe("idle");
    expect(result.current.session).toBeNull();
    expect(peer.closed).toBe(true);
    await waitFor(() => {
      expect(calls.some((call) => call.method === "DELETE")).toBe(true);
    });

    sse.close();
  });

  it("buffers ICE candidates that arrive before the offer", async () => {
    const sse = controlledStream();
    installFetch(sse);

    const { result } = renderHook(() => useWebRtcViewer());
    await act(async () => {
      await result.current.start();
    });

    const peer = FakePeer.last!;
    await act(async () => {
      sse.push(
        'event: signal\ndata: {"type":"ice","candidate":{"candidate":"candidate:1 1 UDP 1 10.0.0.1 5000 typ host","sdpMid":"0","sdpMLineIndex":0}}\n\n',
      );
    });
    expect(peer.addIceCandidate).not.toHaveBeenCalled();

    await act(async () => {
      sse.push('event: signal\ndata: {"type":"offer","sdp":"offer-sdp"}\n\n');
    });
    await waitFor(() => {
      expect(peer.addIceCandidate).toHaveBeenCalledWith({
        candidate: "candidate:1 1 UDP 1 10.0.0.1 5000 typ host",
        sdpMid: "0",
        sdpMLineIndex: 0,
      });
    });

    sse.close();
  });

  it("returns to waiting when the phone says bye", async () => {
    const sse = controlledStream();
    installFetch(sse);

    const { result } = renderHook(() => useWebRtcViewer());
    await act(async () => {
      await result.current.start();
    });

    const peer = FakePeer.last!;
    act(() => {
      peer.ontrack?.({ streams: [{ id: "media" }] });
    });
    expect(result.current.status).toBe("live");

    await act(async () => {
      sse.push('event: signal\ndata: {"type":"bye"}\n\n');
    });

    await waitFor(() => {
      expect(result.current.status).toBe("waiting");
    });
    expect(result.current.stream).toBeNull();

    sse.close();
  });

  it("surfaces a failed session creation", async () => {
    const sse = controlledStream();
    installFetch(sse, {
      "/api/camera/sessions": {
        ok: false,
        status: 429,
        json: async () => ({ error: "Too many camera sessions. Close one first." }),
      } as unknown as Response,
    });

    const { result } = renderHook(() => useWebRtcViewer());
    await act(async () => {
      await result.current.start();
    });

    expect(result.current.status).toBe("error");
    expect(result.current.error).toBe("Too many camera sessions. Close one first.");
    expect(FakePeer.last).toBeNull();

    sse.close();
  });

  it("reports a failed peer connection", async () => {
    const sse = controlledStream();
    installFetch(sse);

    const { result } = renderHook(() => useWebRtcViewer());
    await act(async () => {
      await result.current.start();
    });

    const peer = FakePeer.last!;
    peer.connectionState = "failed";
    act(() => {
      peer.onconnectionstatechange?.();
    });

    expect(result.current.status).toBe("error");
    expect(result.current.error).toContain("connection failed");

    sse.close();
  });
});
