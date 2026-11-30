/**
 * MJPEG stream helpers. A LAN camera source (typically a phone running an MJPEG
 * streamer) answers `multipart/x-mixed-replace` with a sequence of JPEG frames.
 */

export function isMjpegContentType(contentType: string | null): boolean {
  return Boolean(contentType) && contentType.toLowerCase().includes("multipart/x-mixed-replace");
}

export function mjpegBoundary(contentType: string): string | null {
  const match = /boundary=(?:"([^"]+)"|([^";]+))/i.exec(contentType);
  const boundary = (match?.[1] ?? match?.[2] ?? "").trim();
  return boundary.length > 0 ? boundary : null;
}

const SOI_START = "\u00ff\u00d8";

function toBytes(content: string): Uint8Array {
  const bytes = new Uint8Array(content.length);
  for (let i = 0; i < content.length; i += 1) {
    bytes[i] = content.charCodeAt(i) & 0xff;
  }
  return bytes;
}

export interface MjpegExtraction {
  frames: Uint8Array[];
  /** Unparsed tail of the buffer (partial frame or trailing boundary). */
  remainder: string;
}

/**
 * Extract complete JPEG frames from a (possibly partial) MJPEG multipart buffer.
 * Content between the boundary delimiters is headers + one JPEG frame; only frames
 * starting with the JPEG SOI marker are accepted.
 */
export function extractMjpegFrames(buffer: string, boundary: string): MjpegExtraction {
  const delimiter = `--${boundary}`;
  const closing = `${delimiter}--`;
  const frames: Uint8Array[] = [];
  let contentStart = -1;
  let inFrame = false;
  let consumed = 0;

  let idx = buffer.indexOf(delimiter, consumed);
  while (idx !== -1) {
    const isClosing = buffer.startsWith(closing, idx);
    const tokenEnd = idx + delimiter.length;
    if (!inFrame) {
      contentStart = tokenEnd + 2;
      inFrame = true;
      consumed = tokenEnd;
      idx = buffer.indexOf(delimiter, consumed);
      continue;
    }
    const contentEnd = idx - 2;
    const content = buffer.slice(contentStart, contentEnd);
    const headerEnd = content.indexOf("\r\n\r\n");
    const frame = headerEnd === -1 ? "" : content.slice(headerEnd + 4);
    if (frame.startsWith(SOI_START)) frames.push(toBytes(frame));
    if (isClosing) {
      consumed = buffer.length;
      break;
    }
    contentStart = tokenEnd + 2;
    consumed = tokenEnd;
    idx = buffer.indexOf(delimiter, consumed);
  }

  return { frames, remainder: buffer.slice(consumed) };
}
