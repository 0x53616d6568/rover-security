import { useEffect, useRef, useState } from "react";
import {
  Camera,
  Check,
  Copy,
  HardDrive,
  Link2,
  MonitorPlay,
  RefreshCw,
  VideoOff,
} from "lucide-react";

import { useCameraSource } from "../../camera/useCameraSource";
import { cameraPublishUrl, useWebRtcViewer } from "../../camera/webrtc";
import { readText } from "../../shared/lib/readings";
import { Button, Field, Input, PageHeader, Panel, PanelHeader, StatusPill } from "../../shared/ui";

const READY_TOKENS = ["ready", "streaming", "live", "available"];

const VIEWER_META = {
  idle: { tone: "neutral", label: "Idle" },
  waiting: { tone: "warn", label: "Waiting for phone" },
  connecting: { tone: "warn", label: "Connecting" },
  live: { tone: "live", label: "Live" },
  error: { tone: "danger", label: "Error" },
};

function formatCountdown(expiresAt, now) {
  const remaining = Math.max(0, Math.floor((expiresAt - now) / 1000));
  const minutes = Math.floor(remaining / 60);
  const seconds = String(remaining % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

export default function CameraScreen({ state }) {
  const raw = state.telemetry?.raw ?? {};
  const cameraState = readText(raw, "CAMERA", "not configured");
  const ready = READY_TOKENS.includes(cameraState.toLowerCase());

  const viewer = useWebRtcViewer();
  const { status, error, session, stream, start, stop } = viewer;

  const mjpeg = useCameraSource();
  const [sourceUrl, setSourceUrl] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);

  const videoRef = useRef(null);

  const live = status === "live" && Boolean(stream);
  const mjpegStreaming = mjpeg.status === "live";
  const meta = VIEWER_META[status] ?? VIEWER_META.idle;

  const publishLink = session
    ? `${cameraPublishUrl()}?code=${encodeURIComponent(session.code)}`
    : cameraPublishUrl();

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream ?? null;
    return () => {
      video.srcObject = null;
    };
  }, [stream, videoRef]);

  useEffect(() => {
    if (!session) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [session]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(publishLink);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const handleMjpegConnect = async () => {
    const trimmed = sourceUrl.trim();
    if (!trimmed) return;
    await mjpeg.start(trimmed);
  };

  const hasFeed = live || mjpegStreaming;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Auxiliary payload"
        title="Camera"
        description="The camera is mounted on the rover and streams straight to this dashboard over an encrypted peer-to-peer WebRTC link — on the same Wi-Fi it never leaves the room, and over the internet it connects directly with no laptop or tunnel. The phone only transmits; the dashboard stays on the operator device."
        meta={
          <>
            <StatusPill tone={ready ? "live" : "neutral"} label={cameraState} dot={false} />
            <StatusPill
              tone={live ? "live" : status === "error" ? "danger" : status === "idle" ? "neutral" : "warn"}
              label={meta.label}
              dot={status !== "idle"}
              pulse={live}
            />
            <StatusPill tone="neutral" label={`Storage ${readText(raw, "STORAGE", "unavailable")}`} dot={false} />
          </>
        }
      />

      <div className="grid gap-4 xl:grid-cols-[1.5fr_0.5fr]">
        <Panel className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <div className="flex items-center gap-2">
              <Camera size={14} className="text-accent" />
              <span className="text-xs font-medium text-ink">External camera feed</span>
            </div>
            <StatusPill tone={live ? "live" : "neutral"} label={live ? "WebRTC live" : "Offline"} dot={live} />
          </div>

          <div className="relative aspect-video w-full overflow-hidden bg-[#050807]">
            {live ? (
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="h-full w-full object-cover"
              />
            ) : mjpeg.frameUrl ? (
              <img src={mjpeg.frameUrl} alt="Rover camera feed" className="h-full w-full object-cover" />
            ) : (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center">
                <VideoOff size={22} className="text-ink-faint" />
                <p className="max-w-sm text-sm leading-relaxed text-ink-faint">
                  {status === "waiting"
                    ? "Waiting for the phone to join…"
                    : status === "connecting"
                      ? "Connecting to the camera…"
                      : "No camera connected. Generate a code to pair the phone."}
                </p>
              </div>
            )}

            {hasFeed && (
              <div className="pointer-events-none absolute left-3 top-3 space-y-1 font-mono text-[10px] text-ink-muted">
                <div className="rounded-sm bg-black/65 px-2 py-1">Speed {readText(raw, "SPEED", "—")} m/s</div>
                <div className="rounded-sm bg-black/65 px-2 py-1">Heading {readText(raw, "HEADING", "—")}°</div>
                <div className="rounded-sm bg-black/65 px-2 py-1">Pitch {readText(raw, "PITCH", "—")}°</div>
                <div className="rounded-sm bg-black/65 px-2 py-1">Roll {readText(raw, "ROLL", "—")}°</div>
              </div>
            )}

            <div className="absolute bottom-3 right-3 rounded-sm bg-black/65 px-2 py-1 font-mono text-[10px] text-ink-faint">
              {live ? "peer-to-peer" : mjpegStreaming ? "LAN proxy" : "no feed"}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 border-t border-line p-4 sm:grid-cols-4">
            {[
              ["Camera", cameraState],
              ["Storage", readText(raw, "STORAGE", "unavailable")],
              ["Resolution", readText(raw, "CAM_RES", "N/A")],
              ["Last capture", readText(raw, "LAST_CAPTURE", "—")],
            ].map(([label, value]) => (
              <div key={label} className="reading">
                <span className="label">{label}</span>
                <span className="value text-sm">{value}</span>
              </div>
            ))}
          </div>
        </Panel>

        <div className="space-y-4">
          <Panel className="p-4">
            <PanelHeader
              eyebrow="Direct camera"
              title="Pair the rover phone"
              description="Open the camera page on the phone, enter the code, and allow camera access. Video flows directly to this dashboard — nothing is recorded and the backend only relays the connection setup."
              actions={<StatusPill tone={meta.tone} label={meta.label} dot={status !== "idle"} pulse={live} />}
            />

            <div className="mt-4 space-y-3">
              {session ? (
                <>
                  <div className="rounded-md border border-line bg-bg-elevated px-4 py-4 text-center">
                    <div className="micro-label">Pairing code</div>
                    <div className="mt-1 font-mono text-4xl tracking-[0.3em] text-ink">{session.code}</div>
                    <div className="mt-2 text-[11px] text-ink-faint">
                      Expires in {formatCountdown(session.pairExpiresAt, now)}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <span className="micro-label">Camera page</span>
                    <div className="flex items-center gap-2">
                      <code className="min-w-0 flex-1 truncate rounded-sm border border-line bg-surface-2 px-2 py-1.5 font-mono text-[11px] text-ink-muted">
                        {publishLink}
                      </code>
                      <Button size="sm" variant="secondary" onClick={() => void copyLink()} aria-label="Copy camera link">
                        {copied ? <Check size={13} /> : <Copy size={13} />}
                      </Button>
                    </div>
                    <p className="text-[11px] leading-relaxed text-ink-faint">
                      Scan-free: open this link on the phone, or enter the code at the camera page. The link already
                      carries the code.
                    </p>
                  </div>

                  <div className="flex gap-2">
                    <Button size="sm" variant="secondary" className="flex-1" onClick={() => void start()}>
                      <RefreshCw size={13} />
                      New code
                    </Button>
                    <Button size="sm" variant="stop" className="flex-1" onClick={stop}>
                      End session
                    </Button>
                  </div>
                </>
              ) : (
                <Button size="sm" onClick={() => void start()}>
                  <Link2 size={13} />
                  Generate pairing code
                </Button>
              )}

              {error && (
                <p role="alert" className="rounded-sm border border-danger-line bg-danger-soft px-3 py-2 text-xs leading-relaxed text-danger">
                  {error}
                </p>
              )}

              {live && (
                <p className="text-[11px] leading-relaxed text-live">
                  Connected. Keep the camera page open on the phone — closing it stops the video.
                </p>
              )}
            </div>
          </Panel>

          <Panel className="p-4">
            <details className="group">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2">
                <div>
                  <div className="micro-label">Fallback</div>
                  <div className="text-sm font-medium text-ink">LAN MJPEG source</div>
                </div>
                <StatusPill
                  tone={mjpegStreaming ? "live" : mjpeg.status === "error" ? "danger" : "neutral"}
                  label={mjpegStreaming ? "Live" : mjpeg.status === "error" ? "Error" : "Off"}
                  dot={mjpegStreaming}
                />
              </summary>

              <div className="mt-3 space-y-3">
                <p className="text-[11px] leading-relaxed text-ink-faint">
                  Only works when the API can reach the camera on the same LAN. Use WebRTC for Wi-Fi and internet —
                  a hosted backend cannot reach a private 192.168.x.x address.
                </p>
                <Field
                  label="MJPEG stream URL"
                  htmlFor="camera-source-url"
                  hint="http://192.168.1.42:8080/video — the camera's LAN address and MJPEG port."
                >
                  <Input
                    id="camera-source-url"
                    value={sourceUrl}
                    onChange={(event) => setSourceUrl(event.target.value)}
                    placeholder="http://192.168.1.42:8080/video"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </Field>
                {mjpegStreaming ? (
                  <Button variant="stop" size="sm" onClick={mjpeg.stop}>
                    Stop feed
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={mjpeg.status === "connecting" || !sourceUrl.trim()}
                    onClick={() => void handleMjpegConnect()}
                  >
                    {mjpeg.status === "connecting" ? "Connecting…" : "Connect camera"}
                  </Button>
                )}
                {mjpeg.error && <p className="text-xs text-danger">{mjpeg.error}</p>}
              </div>
            </details>
          </Panel>

          <Panel className="p-4">
            <PanelHeader
              eyebrow="Contract"
              title="Camera controls"
              description="Phase 1 defines no camera-control characteristic, so there is nothing to control yet. The phone source is operator-owned and carries no motor authority."
              actions={<StatusPill tone="warn" label="Not wired" dot={false} />}
            />
            <ul className="mt-4 space-y-2">
              {[
                ["Select camera", MonitorPlay],
                ["Resolution", Camera],
                ["Orientation", MonitorPlay],
                ["Capture", HardDrive],
              ].map(([label, Icon]) => (
                <li
                  key={label}
                  className="flex items-center justify-between rounded-sm border border-line bg-bg-elevated px-3 py-2 text-xs text-ink-faint"
                >
                  <span className="flex items-center gap-2">
                    <Icon size={13} />
                    {label}
                  </span>
                  <span className="font-mono text-[10px] uppercase tracking-[0.1em]">unsupported</span>
                </li>
              ))}
            </ul>
          </Panel>

          <div className="rounded-md border border-accent/25 bg-accent-soft px-4 py-3 text-[11px] leading-relaxed text-accent">
            Do not enable capture controls from the UI alone. Add the characteristic to the firmware contract,
            validate it on hardware, then wire it here. The phone-as-camera path streams video only; no capture or
            recording path is exposed.
          </div>
        </div>
      </div>
    </div>
  );
}
