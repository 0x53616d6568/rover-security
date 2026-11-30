import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useCameraPublisher } from "./useCameraPublisher";

function encodeLatin1(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i += 1) bytes[i] = value.charCodeAt(i) & 0xff;
  return bytes;
}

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
  headers: Record<string, string>;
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
      headers: (init.headers as Record<string, string>) ?? {},
    });

    for (const [key, response] of Object.entries(overrides)) {
      if (url.includes(key)) return response;
    }

    if (url === "/api/camera/publish/claim") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          sessionId: "s1",
          publisherToken: "token-abc",
          expiresAt: Date.now() + 3_600_000,
          iceServers: [{ urls: "stun:stun.example.org" }],
        }),
      } as unknown as Response;
    }

    if (url === "/api/camera/publish/s1/events") {
      return {
        ok: true,
        status: 200,
        body: { getReader: () => sse.reader },
      } as unknown as Response;
    }

    if (url.endsWith("/signal")) {
      return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response;
    }

    return { ok: false, status: 404, json: async () => ({ error: "unexpected" }) } as unknown as Response;
  });

  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

function fakeMedia(label: string) {
  const track = { kind: "video", label, stop: vi.fn() };
  const stream = {
    id: `stream-${label}`,
    getTracks: () => [track],
    getVideoTracks: () => [track],
  } as unknown as MediaStream;
  return { track, stream };
}

function stubMediaDevices(getUserMedia: ReturnType<typeof vi.fn>) {
  Object.defineProperty(navigator, "mediaDevices", {
    value: { getUserMedia },
    configurable: true,
  });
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
  added: Array<{ track: unknown; stream: unknown }> = [];
  sender = { track: { kind: "video" }, replaceTrack: vi.fn(async () => undefined) };
  addIceCandidate = vi.fn(async () => undefined);

  constructor(config: RTCConfiguration) {
    this.config = config;
    FakePeer.last = this;
  }

  addTrack(track: unknown, stream: unknown) {
    this.added.push({ track, stream });
  }

  getSenders() {
    return [this.sender];
  }

  async createOffer() {
    this.signalingState = "have-local-offer";
    return { type: "offer", sdp: "offer-sdp" };
  }

  async setLocalDescription(description: unknown) {
    this.localDescription = description;
  }

  async setRemoteDescription(description: unknown) {
    this.remoteDescription = description;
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
  // Remove the stub so the next test starts from jsdom's default (no capture).
  delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useCameraPublisher", () => {
  it("claims the code, captures the rear camera, and offers once", async () => {
    const sse = controlledStream();
    const calls = installFetch(sse);
    const { track, stream } = fakeMedia("environment");
    const getUserMedia = vi.fn(async () => stream);
    stubMediaDevices(getUserMedia);

    const { result } = renderHook(() => useCameraPublisher());

    await act(async () => {
      await result.current.start("123456");
    });

    expect(result.current.status).toBe("waiting");
    expect(result.current.stream).toBe(stream);
    expect(calls[0]).toMatchObject({ url: "/api/camera/publish/claim", method: "POST" });
    expect(calls[0]?.body).toEqual({ code: "123456" });
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });

    const peer = FakePeer.last!;
    expect(peer.added).toHaveLength(1);
    expect(peer.added[0]?.track).toBe(track);

    // Presence and an explicit hello both ask for an offer; only one is sent.
    await act(async () => {
      sse.push(
        'event: presence\ndata: {"viewer":true,"publisher":false}\n\nevent: signal\ndata: {"type":"hello"}\n\n',
      );
    });
    await waitFor(() => {
      expect(calls.filter((call) => signalBody(call)?.type === "offer")).toHaveLength(1);
    });
    const offer = calls.find((call) => signalBody(call)?.type === "offer")!;
    expect(offer.headers["x-camera-token"]).toBe("token-abc");
    expect(offer.url).toBe("/api/camera/publish/s1/signal");

    await act(async () => {
      sse.push('event: signal\ndata: {"type":"answer","sdp":"answer-sdp"}\n\n');
    });
    await waitFor(() => {
      expect(peer.remoteDescription).toEqual({ type: "answer", sdp: "answer-sdp" });
    });
    expect(result.current.status).toBe("connecting");

    peer.connectionState = "connected";
    act(() => {
      peer.onconnectionstatechange?.();
    });
    expect(result.current.status).toBe("live");

    act(() => {
      result.current.stop();
    });
    expect(result.current.status).toBe("idle");
    expect(track.stop).toHaveBeenCalled();
    expect(peer.closed).toBe(true);

    sse.close();
  });

  it("flips to the front camera and replaces the sender track", async () => {
    const sse = controlledStream();
    installFetch(sse);
    const rear = fakeMedia("environment");
    const front = fakeMedia("user");
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(rear.stream)
      .mockResolvedValueOnce(front.stream);
    stubMediaDevices(getUserMedia);

    const { result } = renderHook(() => useCameraPublisher());
    await act(async () => {
      await result.current.start("123456");
    });

    await act(async () => {
      await result.current.flip();
    });

    expect(result.current.facing).toBe("user");
    expect(getUserMedia).toHaveBeenLastCalledWith({
      audio: false,
      video: { facingMode: { ideal: "user" }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    expect(FakePeer.last?.sender.replaceTrack).toHaveBeenCalledWith(front.track);
    expect(rear.track.stop).toHaveBeenCalled();
    expect(result.current.stream).toBe(front.stream);

    sse.close();
  });

  it("surfaces a rejected pairing code without touching the camera", async () => {
    const sse = controlledStream();
    installFetch(sse, {
      "/api/camera/publish/claim": {
        ok: false,
        status: 409,
        json: async () => ({ error: "Camera code already used." }),
      } as unknown as Response,
    });
    const getUserMedia = vi.fn();
    stubMediaDevices(getUserMedia);

    const { result } = renderHook(() => useCameraPublisher());
    await act(async () => {
      await result.current.start("123456");
    });

    expect(result.current.status).toBe("error");
    expect(result.current.error).toBe("Camera code already used.");
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(FakePeer.last).toBeNull();

    sse.close();
  });

  it("explains when the browser cannot capture video", async () => {
    const sse = controlledStream();
    installFetch(sse);
    // No mediaDevices on this navigator.

    const { result } = renderHook(() => useCameraPublisher());
    await act(async () => {
      await result.current.start("123456");
    });

    expect(result.current.status).toBe("error");
    expect(result.current.error).toContain("cannot capture video");

    sse.close();
  });

  it("reports a failed peer connection", async () => {
    const sse = controlledStream();
    installFetch(sse);
    stubMediaDevices(vi.fn(async () => fakeMedia("environment").stream));

    const { result } = renderHook(() => useCameraPublisher());
    await act(async () => {
      await result.current.start("123456");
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
