import { useState } from "react";
import { Camera, HardDrive, MonitorPlay, VideoOff } from "lucide-react";

import { useCameraSource } from "../../camera/useCameraSource";
import { readText } from "../../shared/lib/readings";
import { Button, Field, Input, PageHeader, Panel, PanelHeader, StatusPill } from "../../shared/ui";

const READY_TOKENS = ["ready", "streaming", "live", "available"];

export default function CameraScreen({ state }) {
  const raw = state.telemetry?.raw ?? {};
  const cameraState = readText(raw, "CAMERA", "not configured");
  const ready = READY_TOKENS.includes(cameraState.toLowerCase());

  const { status, error, frameUrl, start, stop } = useCameraSource();
  const [sourceUrl, setSourceUrl] = useState("");

  const streaming = status === "live";

  const handleConnect = async () => {
    const trimmed = sourceUrl.trim();
    if (!trimmed) return;
    await start(trimmed);
  };

  const handleStop = () => {
    stop();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Auxiliary payload"
        title="Camera"
        description="Phase 1 defines no camera-control characteristic and the ESP32-CAM is optional. For the field build the camera source is an external device on the rover: a phone (or any LAN MJPEG camera) streams video and this console previews it here. The dashboard stays on the operator device; the camera only streams."
        meta={
          <>
            <StatusPill tone={ready ? "live" : "neutral"} label={cameraState} dot={false} />
            <StatusPill
              tone={streaming ? "live" : status === "error" ? "danger" : "neutral"}
              label={streaming ? "Streaming" : status === "error" ? "Source error" : "Source idle"}
              dot={false}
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
            <StatusPill tone={streaming ? "live" : "neutral"} label={streaming ? "Live" : "Offline"} dot={streaming} />
          </div>

          <div className="relative aspect-video w-full overflow-hidden bg-[#050807]">
            {frameUrl ? (
              <img src={frameUrl} alt="Rover camera feed" className="h-full w-full object-cover" />
            ) : (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center">
                <VideoOff size={22} className="text-ink-faint" />
                <p className="max-w-sm text-sm leading-relaxed text-ink-faint">
                  {streaming ? "Waiting for frames…" : "No camera source connected."}
                </p>
              </div>
            )}

            {streaming && (
              <div className="pointer-events-none absolute left-3 top-3 space-y-1 font-mono text-[10px] text-ink-muted">
                <div className="rounded-sm bg-black/65 px-2 py-1">Speed {readText(raw, "SPEED", "—")} m/s</div>
                <div className="rounded-sm bg-black/65 px-2 py-1">Heading {readText(raw, "HEADING", "—")}°</div>
                <div className="rounded-sm bg-black/65 px-2 py-1">Pitch {readText(raw, "PITCH", "—")}°</div>
                <div className="rounded-sm bg-black/65 px-2 py-1">Roll {readText(raw, "ROLL", "—")}°</div>
              </div>
            )}

            <div className="absolute bottom-3 right-3 rounded-sm bg-black/65 px-2 py-1 font-mono text-[10px] text-ink-faint">
              {state.telemetry ? new Date(state.telemetry.receivedAt).toLocaleTimeString() : "no frame"}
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
              eyebrow="Camera source"
              title="External camera (MVP)"
              description="Mount the camera on the rover. For the MVP a phone running an MJPEG streamer such as IP Webcam is enough — the phone only streams, it does not open the dashboard. Any LAN MJPEG camera works. Paste its LAN stream URL to preview the feed here."
            />
            <div className="mt-4 space-y-3">
              <Field label="MJPEG stream URL" htmlFor="camera-source-url" hint="http://192.168.1.42:8080/video — the camera's LAN address and MJPEG port.">
                <Input
                  id="camera-source-url"
                  value={sourceUrl}
                  onChange={(event) => setSourceUrl(event.target.value)}
                  placeholder="http://192.168.1.42:8080/video"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
              {streaming ? (
                <Button variant="stop" size="sm" onClick={handleStop}>
                  Stop feed
                </Button>
              ) : (
                <Button
                  size="sm"
                  disabled={status === "connecting" || !sourceUrl.trim()}
                  onClick={() => void handleConnect()}
                >
                  {status === "connecting" ? "Connecting…" : "Connect camera"}
                </Button>
              )}
              {error && <p className="text-xs text-danger">{error}</p>}
            </div>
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
            validate it on hardware, then wire it here. The phone-as-camera MVP streams video only; no capture or
            recording path is exposed.
          </div>
        </div>
      </div>
    </div>
  );
}
