import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useCameraSource } from "./useCameraSource";

const BOUNDARY = "frameabc123";
const DELIMITER = `--${BOUNDARY}`;

function jpeg(byte: number, marker: number): string {
  return String.fromCharCode(0xff, 0xd8, byte, marker, 0xd9);
}

function stream(...frames: string[]): string {
  let out = "";
  for (const frame of frames) {
    out += `${DELIMITER}\r\nContent-Type: image/jpeg\r\n\r\n${frame}\r\n`;
  }
  return `${out}${DELIMITER}--`;
}

function encodeLatin1(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i += 1) bytes[i] = value.charCodeAt(i) & 0xff;
  return bytes;
}

function fakeResponse(contentType: string) {
  const queue = [encodeLatin1(stream(jpeg(0x12, 0x34)))];
  const body = {
    getReader() {
      let index = 0;
      return {
        read: async () => {
          if (index >= queue.length) return { done: true, value: undefined };
          const value = queue[index];
          index += 1;
          return { done: false, value };
        },
      };
    },
  };
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? contentType : null) },
    body,
  };
}

describe("useCameraSource", () => {
  beforeEach(() => {
    const fetchMock = vi.fn(async () =>
      fakeResponse(`multipart/x-mixed-replace; boundary=${BOUNDARY}`) as unknown as Response,
    );
    vi.stubGlobal("fetch", fetchMock);
    Object.defineProperty(URL, "createObjectURL", { value: vi.fn(() => "blob:mock-frame"), configurable: true });
    Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn(), configurable: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("connects, adopts the first frame, and can stop", async () => {
    const { result } = renderHook(() => useCameraSource());

    expect(result.current.status).toBe("idle");
    expect(result.current.frameUrl).toBeNull();

    await act(async () => {
      await result.current.start("http://192.168.1.42:8080/video");
    });

    await waitFor(() => {
      expect(result.current.status).toBe("live");
    });
    expect(result.current.frameUrl).toBe("blob:mock-frame");

    act(() => {
      result.current.stop();
    });
    expect(result.current.status).toBe("idle");
    expect(result.current.frameUrl).toBeNull();
  });

  it("reports an error when the stream cannot be opened", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        ({
          ok: false,
          status: 502,
          headers: { get: () => null },
          body: null,
        }) as unknown as Response,
      ),
    );

    const { result } = renderHook(() => useCameraSource());
    await act(async () => {
      await result.current.start("http://192.168.1.42:8080/video");
    });

    expect(result.current.status).toBe("error");
    expect(result.current.error).toContain("refused");
  });
});
