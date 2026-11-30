import { isMjpegContentType, mjpegBoundary, extractMjpegFrames } from "./mjpeg";

export const CAMERA_STREAM_PATH = "/api/camera/stream";

type FrameListener = (frame: Uint8Array) => void;

/**
 * Camera source adapter for an externally held camera: a phone taped to the robot
 * running an MJPEG streamer. Frames arrive over the backend-proxied MJPEG stream
 * and are handed to listeners as JPEG byte arrays. No motor authority is implied.
 */
export class PhoneCameraSource {
  readonly id = "phone";
  readonly kind = "phone";

  private controller: AbortController | null = null;
  private listeners = new Set<FrameListener>();

  onFrame(listener: FrameListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  stop(): void {
    this.controller?.abort();
    this.controller = null;
  }

  async start(sourceUrl: string): Promise<void> {
    this.stop();
    const controller = new AbortController();
    this.controller = controller;
    const response = await fetch(`${CAMERA_STREAM_PATH}?source=${encodeURIComponent(sourceUrl)}`, {
      method: "GET",
      signal: controller.signal,
    });

    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Camera stream refused (${response.status}).`);
    }

    const contentType = response.headers.get("content-type");
    if (!isMjpegContentType(contentType)) {
      throw new Error("Camera stream did not return an MJPEG stream.");
    }
    const boundary = mjpegBoundary(contentType ?? "");
    if (!boundary) {
      throw new Error("Camera stream response omitted a multipart boundary.");
    }

    const stream = response.body;
    if (!stream) {
      throw new Error("Camera stream body is unavailable.");
    }

    const reader = stream.getReader();
    const decoder = new TextDecoder("latin1");
    let pending = "";

    const deliverFrames = () => {
      const { frames, remainder } = extractMjpegFrames(pending, boundary);
      pending = remainder;
      for (const frame of frames) {
        for (const listener of this.listeners) {
          listener(frame);
        }
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      deliverFrames();
    }
    deliverFrames();
  }
}
