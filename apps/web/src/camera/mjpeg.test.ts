import { describe, expect, it } from "vitest";

import { extractMjpegFrames, isMjpegContentType, mjpegBoundary } from "./mjpeg";

const BOUNDARY = "frameabc123";
const DELIMITER = `--${BOUNDARY}`;

function jpeg(byte: number, marker: number): string {
  // Minimal fake JPEG bytes encoded as latin1 text: SOI, payload, EOI.
  return String.fromCharCode(0xff, 0xd8, byte, marker, 0xd9);
}

function stream(...frames: string[]): string {
  let out = "";
  for (const frame of frames) {
    out += `${DELIMITER}\r\nContent-Type: image/jpeg\r\n\r\n${frame}\r\n`;
  }
  return `${out}${DELIMITER}--`;
}

describe("isMjpegContentType", () => {
  it("accepts multipart MJPEG responses", () => {
    expect(isMjpegContentType("multipart/x-mixed-replace; boundary=frameabc123")).toBe(true);
    expect(isMjpegContentType("MULTIPART/X-MIXED-REPLACE; boundary=frameabc123")).toBe(true);
  });

  it("rejects other content types", () => {
    expect(isMjpegContentType("image/jpeg")).toBe(false);
    expect(isMjpegContentType(null)).toBe(false);
    expect(isMjpegContentType("")).toBe(false);
  });
});

describe("mjpegBoundary", () => {
  it("reads the quoted and unquoted boundary parameter", () => {
    expect(mjpegBoundary('multipart/x-mixed-replace; boundary=frameabc123')).toBe("frameabc123");
    expect(mjpegBoundary('multipart/x-mixed-replace; boundary="frameabc123"')).toBe("frameabc123");
  });

  it("returns null when no boundary is present", () => {
    expect(mjpegBoundary("multipart/x-mixed-replace")).toBeNull();
  });
});

describe("extractMjpegFrames", () => {
  it("extracts a complete single frame and clears the remainder", () => {
    const buffer = stream(jpeg(0x12, 0x34));
    const { frames, remainder } = extractMjpegFrames(buffer, BOUNDARY);

    expect(frames).toHaveLength(1);
    expect(Array.from(frames[0])).toEqual([0xff, 0xd8, 0x12, 0x34, 0xd9]);
    expect(remainder).toBe("");
  });

  it("extracts every frame of a multi-frame stream", () => {
    const buffer = stream(jpeg(0x11, 0x22), jpeg(0x33, 0x44));
    const { frames } = extractMjpegFrames(buffer, BOUNDARY);

    expect(frames).toHaveLength(2);
    expect(Array.from(frames[0])).toEqual([0xff, 0xd8, 0x11, 0x22, 0xd9]);
    expect(Array.from(frames[1])).toEqual([0xff, 0xd8, 0x33, 0x44, 0xd9]);
  });

  it("keeps a trailing partial frame in the remainder", () => {
    const prefix = `${DELIMITER}\r\nContent-Type: image/jpeg\r\n\r\n${jpeg(0x11, 0x22)}\r\n`;
    const buffer = `${prefix}${DELIMITER}\r\nContent-Type: image/jpeg\r\n\r\npartial`;
    const { frames, remainder } = extractMjpegFrames(buffer, BOUNDARY);

    expect(frames).toHaveLength(1);
    expect(remainder.length).toBeGreaterThan(0);
  });

  it("skips frames that do not start with a JPEG SOI marker", () => {
    const buffer = stream("not-a-jpeg");
    const { frames } = extractMjpegFrames(buffer, BOUNDARY);
    expect(frames).toHaveLength(0);
  });
});
