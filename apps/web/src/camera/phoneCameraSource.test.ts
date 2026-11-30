import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PhoneCameraSource } from "./phoneCameraSource";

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

describe("PhoneCameraSource", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("connects through the backend proxy and emits jpeg frames", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(fakeResponse(`multipart/x-mixed-replace; boundary=${BOUNDARY}`) as unknown as Response);

    const source = new PhoneCameraSource();
    const frames: Uint8Array[] = [];
    const unsubscribe = source.onFrame((frame) => frames.push(frame));
    await source.start("http://192.168.1.42:8080/video");
    unsubscribe();
    source.stop();

    expect(fetchMock).toHaveBeenCalled();
    expect(frames).toHaveLength(1);
    expect(Array.from(frames[0])).toEqual([0xff, 0xd8, 0x12, 0x34, 0xd9]);
  });

  it("rejects when the source does not return an MJPEG stream", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(fakeResponse("text/plain") as unknown as Response);

    const source = new PhoneCameraSource();
    await expect(source.start("http://192.168.1.42:8080/video")).rejects.toThrow(/MJPEG/);
  });
});
