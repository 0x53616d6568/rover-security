import { useEffect, useRef } from "react";
import type { VideoHTMLAttributes } from "react";

interface CameraVideoProps extends VideoHTMLAttributes<HTMLVideoElement> {
  stream: MediaStream | null;
}

/**
 * Attaches a MediaStream to a video element and starts playback. Shared by the
 * Camera tab and the cockpit so both always show the same live stream.
 */
export function CameraVideo({ stream, ...rest }: CameraVideoProps) {
  const ref = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;

    video.srcObject = stream ?? null;
    if (stream) {
      try {
        const playback = video.play?.();
        if (playback && typeof playback.catch === "function") playback.catch(() => undefined);
      } catch {
        // Autoplay can be blocked; the muted video still renders.
      }
    }

    return () => {
      video.srcObject = null;
    };
  }, [stream]);

  return <video ref={ref} autoPlay playsInline muted {...rest} />;
}
