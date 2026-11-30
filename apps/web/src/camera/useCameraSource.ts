import { useCallback, useEffect, useRef, useState } from "react";

import { PhoneCameraSource } from "./phoneCameraSource";
import type { CameraSourceStatus } from "./types";

export interface UseCameraSourceResult {
  status: CameraSourceStatus;
  error?: string;
  frameUrl: string | null;
  start: (sourceUrl: string) => Promise<void>;
  stop: () => void;
}

/** Drives the camera source: connect, receive MJPEG frames, expose a blob URL. */
export function useCameraSource(): UseCameraSourceResult {
  const sourceRef = useRef<PhoneCameraSource | null>(null);
  const frameUrlRef = useRef<string | null>(null);
  const [status, setStatus] = useState<CameraSourceStatus>("idle");
  const [error, setError] = useState<string | undefined>(undefined);
  const [frameUrl, setFrameUrl] = useState<string | null>(null);

  const releaseFrame = useCallback(() => {
    if (frameUrlRef.current) {
      URL.revokeObjectURL(frameUrlRef.current);
      frameUrlRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    sourceRef.current?.stop();
    sourceRef.current = null;
    releaseFrame();
    setStatus("idle");
    setFrameUrl(null);
  }, [releaseFrame]);

  const start = useCallback(
    async (sourceUrl: string) => {
      stop();
      const source = new PhoneCameraSource();
      sourceRef.current = source;
      setStatus("connecting");
      setError(undefined);
      setFrameUrl(null);

      const unsubscribe = source.onFrame((frame) => {
        releaseFrame();
        const nextUrl = URL.createObjectURL(new Blob([frame.slice().buffer], { type: "image/jpeg" }));
        frameUrlRef.current = nextUrl;
        setFrameUrl(nextUrl);
        setStatus("live");
      });

      try {
        await source.start(sourceUrl);
      } catch (caught) {
        unsubscribe();
        source.stop();
        sourceRef.current = null;
        setStatus("error");
        setError(caught instanceof Error ? caught.message : "Camera stream failed.");
      }
    },
    [releaseFrame, stop],
  );

  useEffect(
    () => () => {
      sourceRef.current?.stop();
      sourceRef.current = null;
      releaseFrame();
    },
    [releaseFrame],
  );

  return { status, error, frameUrl, start, stop };
}
