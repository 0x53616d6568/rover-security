import { useEffect, useRef, useState } from "react";
import { Camera, RefreshCw, Video, VideoOff } from "lucide-react";

import { useCameraPublisher } from "../../camera/webrtc/useCameraPublisher";
import { Button, StatusPill } from "../../shared/ui";
import type { PillTone } from "../../shared/ui/StatusPill";

const STATUS_META: Record<string, { tone: PillTone; label: string }> = {
  idle: { tone: "neutral", label: "Idle" },
  connecting: { tone: "warn", label: "Pairing" },
  waiting: { tone: "warn", label: "Waiting for dashboard" },
  live: { tone: "live", label: "Streaming" },
  error: { tone: "danger", label: "Error" },
};

function readCodeFromUrl(): string {
  if (typeof window === "undefined") return "";
  const raw = new URLSearchParams(window.location.search).get("code") ?? "";
  return raw.replace(/\D/g, "").slice(0, 6);
}

/**
 * Standalone camera transmitter for the phone. It is deliberately not the
 * dashboard: no rover controls, no telemetry, just capture and publish.
 */
export default function PublishScreen() {
  const [code, setCode] = useState(readCodeFromUrl);
  const { status, error, stream, facing, start, flip, stop } = useCameraPublisher();
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const active = status !== "idle" && (status !== "error" || Boolean(stream));

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream;
    return () => {
      video.srcObject = null;
    };
  }, [stream]);

  const handleStart = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (code.length !== 6) return;
    await start(code);
  };

  const meta = STATUS_META[status] ?? STATUS_META.idle;

  return (
    <div className="flex min-h-screen flex-col bg-bg text-ink">
      <header className="border-b border-line px-5 py-4">
        <div className="mx-auto flex max-w-md items-center gap-2.5">
          <img src="/roverx-mark.svg" alt="" className="h-8 w-8 shrink-0" />
          <div className="min-w-0">
            <div className="micro-label">ROVERX</div>
            <div className="truncate text-sm font-medium">Camera transmitter</div>
          </div>
          <div className="ml-auto">
            <StatusPill tone={meta.tone} label={meta.label} pulse={status === "live"} dot={status !== "idle"} />
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-md flex-1 px-5 py-6">
        {!active ? (
          <form onSubmit={handleStart} className="space-y-6">
            <div className="space-y-2">
              <h1 className="text-lg font-medium">Turn this phone into the rover camera</h1>
              <p className="text-sm leading-relaxed text-ink-muted">
                Enter the 6-digit code shown on the dashboard. The phone only captures and streams —
                the dashboard stays on the operator device.
              </p>
            </div>

            <label className="block">
              <span className="micro-label">Pairing code</span>
              <input
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                placeholder="000000"
                aria-label="Pairing code"
                className="mt-2 w-full rounded-md border border-line bg-surface-2 px-4 py-4 text-center font-mono text-3xl tracking-[0.35em] text-ink outline-none transition-colors focus:border-accent"
              />
            </label>

            <Button type="submit" size="lg" className="w-full" disabled={code.length !== 6}>
              <Video size={15} />
              Start streaming
            </Button>

            {error && (
              <p role="alert" className="rounded-sm border border-danger-line bg-danger-soft px-3 py-2 text-xs leading-relaxed text-danger">
                {error}
              </p>
            )}

            <p className="text-[11px] leading-relaxed text-ink-faint">
              Camera access is required. Video is sent directly to the dashboard over an encrypted
              peer-to-peer connection; nothing is recorded or uploaded to storage.
            </p>
          </form>
        ) : (
          <div className="space-y-4">
            <div className="relative overflow-hidden rounded-lg border border-line bg-black">
              {stream ? (
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="aspect-[3/4] w-full object-cover sm:aspect-video"
                />
              ) : (
                <div className="flex aspect-[3/4] w-full flex-col items-center justify-center gap-2 px-6 text-center text-ink-faint sm:aspect-video">
                  <VideoOff size={22} />
                  <p className="text-sm">
                    {status === "connecting" ? "Allow camera access if your browser asks…" : "Starting the camera…"}
                  </p>
                </div>
              )}
              <div className="pointer-events-none absolute left-3 top-3">
                <StatusPill tone={meta.tone} label={meta.label} pulse={status === "live"} />
              </div>
            </div>

            <p className="text-xs leading-relaxed text-ink-muted">
              {status === "waiting"
                ? "Paired. Open the dashboard Camera tab — it connects automatically."
                : status === "live"
                  ? "Streaming to the dashboard. Keep this page open and the screen on."
                  : status === "error"
                    ? error ?? "Something went wrong."
                    : "Allow camera access if your browser asks."}
            </p>

            <div className="flex gap-2">
              <Button size="md" className="flex-1" onClick={() => void flip()}>
                <RefreshCw size={13} />
                {facing === "environment" ? "Front camera" : "Rear camera"}
              </Button>
              <Button size="md" variant="stop" className="flex-1" onClick={stop}>
                Stop
              </Button>
            </div>

            <div className="flex items-center gap-2 text-[11px] text-ink-faint">
              <Camera size={12} />
              {facing === "environment" ? "Rear camera" : "Front camera"} · {status === "live" ? "peer-to-peer" : "not connected"}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
