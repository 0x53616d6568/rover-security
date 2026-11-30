import { afterEach, describe, expect, it, vi } from "vitest";

import {
  claimCameraSession,
  createCameraSession,
  endCameraSession,
  openSignalStream,
  parseSseChunk,
  sendPublisherSignal,
  sendViewerSignal,
} from "./signaling";

function encodeLatin1(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i += 1) bytes[i] = value.charCodeAt(i) & 0xff;
  return bytes;
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

interface RecordedCall {
  url: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
}

function installFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: RecordedCall[] = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({
      url,
      method: init.method ?? "GET",
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      headers: (init.headers as Record<string, string>) ?? {},
    });
    return handler(url, init);
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("parseSseChunk", () => {
  it("parses the event name and data of one block", () => {
    expect(parseSseChunk('event: presence\ndata: {"viewer":true}')).toEqual({
      event: "presence",
      data: '{"viewer":true}',
    });
  });

  it("joins multiple data lines and defaults the event name", () => {
    expect(parseSseChunk("data: line one\ndata: line two")).toEqual({
      event: "message",
      data: "line one\nline two",
    });
  });

  it("ignores comments and returns null when there is no data", () => {
    expect(parseSseChunk(": ping")).toBeNull();
    expect(parseSseChunk("event: presence")).toBeNull();
    expect(parseSseChunk("")).toBeNull();
  });

  it("strips CR line endings", () => {
    expect(parseSseChunk("event: signal\r\ndata: {\"type\":\"hello\"}\r\n")).toEqual({
      event: "signal",
      data: '{"type":"hello"}',
    });
  });

  it("keeps colons inside the data value", () => {
    expect(parseSseChunk('data: {"sdp":"v=0:host"}')?.data).toBe('{"sdp":"v=0:host"}');
  });
});

describe("camera session requests", () => {
  it("creates a session and defaults the ICE server list", async () => {
    const calls = installFetch(() => jsonResponse({ session: { id: "s1", code: "123456" } }));

    const created = await createCameraSession();

    expect(created.session.code).toBe("123456");
    expect(created.iceServers).toEqual([]);
    expect(calls[0]).toMatchObject({ url: "/api/camera/sessions", method: "POST" });
  });

  it("claims a code and returns the publisher token", async () => {
    const calls = installFetch(() =>
      jsonResponse({
        sessionId: "s1",
        publisherToken: "token-abc",
        expiresAt: 123,
        iceServers: [{ urls: "stun:stun.example.org" }],
      }),
    );

    const claimed = await claimCameraSession("123456");

    expect(claimed).toEqual({
      sessionId: "s1",
      publisherToken: "token-abc",
      expiresAt: 123,
      iceServers: [{ urls: "stun:stun.example.org" }],
    });
    expect(calls[0]).toMatchObject({ url: "/api/camera/publish/claim", method: "POST" });
    expect(calls[0]?.body).toEqual({ code: "123456" });
  });

  it("sends the publisher token in a header, never in the URL", async () => {
    const calls = installFetch(() => jsonResponse({ ok: true }));

    await sendPublisherSignal("s1", "token-abc", { type: "hello" });

    expect(calls[0]?.url).toBe("/api/camera/publish/s1/signal");
    expect(calls[0]?.url).not.toContain("token-abc");
    expect(calls[0]?.headers["x-camera-token"]).toBe("token-abc");
    expect(calls[0]?.body).toEqual({ message: { type: "hello" } });
  });

  it("sends viewer signals on the operator route", async () => {
    const calls = installFetch(() => jsonResponse({ ok: true }));

    await sendViewerSignal("s1", { type: "answer", sdp: "v=0" });

    expect(calls[0]).toMatchObject({ url: "/api/camera/sessions/s1/signal", method: "POST" });
    expect(calls[0]?.headers["x-camera-token"]).toBeUndefined();
  });

  it("treats an already-missing session as ended", async () => {
    installFetch(() => jsonResponse({ error: "missing" }, 404));
    await expect(endCameraSession("gone")).resolves.toBeUndefined();
  });

  it("surfaces the server error message for other failures", async () => {
    installFetch(() => jsonResponse({ error: "Too many camera sessions." }, 429));
    await expect(endCameraSession("s1")).rejects.toThrow("Too many camera sessions.");
  });
});

describe("openSignalStream", () => {
  it("dispatches presence and signal events and sends the token header", async () => {
    let readerIndex = 0;
    const blocks = [
      'event: presence\ndata: {"viewer":true,"publisher":false}\n\n',
      'event: signal\ndata: {"type":"hello"}\n\n',
    ];
    const calls = installFetch(() => {
      return {
        ok: true,
        status: 200,
        body: {
          getReader() {
            return {
              read: async () => {
                if (readerIndex >= blocks.length) return { done: true, value: undefined };
                const value = encodeLatin1(blocks[readerIndex]!);
                readerIndex += 1;
                return { done: false, value };
              },
              releaseLock: () => undefined,
            };
          },
        },
      } as unknown as Response;
    });

    const presence = vi.fn();
    const signal = vi.fn();
    const controller = new AbortController();

    await openSignalStream({
      sessionId: "s1",
      role: "publisher",
      token: "token-abc",
      signal: controller.signal,
      handlers: { onPresence: presence, onSignal: signal },
    });

    expect(presence).toHaveBeenCalledWith({ viewer: true, publisher: false });
    expect(signal).toHaveBeenCalledWith({ type: "hello" });
    expect(calls[0]?.url).toBe("/api/camera/publish/s1/events");
    expect(calls[0]?.headers["x-camera-token"]).toBe("token-abc");
  });

  it("handles an event split across two reads", async () => {
    const chunks = [
      'event: signal\ndata: {"type":"of',
      'fer","sdp":"v=0"}\n\n',
    ];
    let index = 0;
    installFetch(
      () =>
        ({
          ok: true,
          status: 200,
          body: {
            getReader: () => ({
              read: async () => {
                if (index >= chunks.length) return { done: true, value: undefined };
                const value = encodeLatin1(chunks[index]!);
                index += 1;
                return { done: false, value };
              },
              releaseLock: () => undefined,
            }),
          },
        }) as unknown as Response,
    );

    const signal = vi.fn();
    await openSignalStream({
      sessionId: "s1",
      role: "viewer",
      signal: new AbortController().signal,
      handlers: { onSignal: signal },
    });

    expect(signal).toHaveBeenCalledWith({ type: "offer", sdp: "v=0" });
  });

  it("rejects with the server message when the stream is refused", async () => {
    installFetch(() => jsonResponse({ error: "Camera session not found." }, 404));

    await expect(
      openSignalStream({
        sessionId: "s1",
        role: "viewer",
        signal: new AbortController().signal,
        handlers: {},
      }),
    ).rejects.toThrow("Camera session not found.");
  });

  it("rejects when the response has no body", async () => {
    installFetch(() => ({ ok: true, status: 200, body: null }) as unknown as Response);

    await expect(
      openSignalStream({
        sessionId: "s1",
        role: "viewer",
        signal: new AbortController().signal,
        handlers: {},
      }),
    ).rejects.toThrow("Camera signaling stream is unavailable.");
  });
});
