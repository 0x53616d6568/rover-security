import { useState } from "react";
import { Battery, Bluetooth, PlugZap, Radio, ShieldCheck, Signal, Wifi } from "lucide-react";

import { readNumber, readText } from "../../shared/lib/readings";
import { formatAge } from "../../protocol/telemetry";
import { Button, Field, Input, PageHeader, Panel, PanelHeader, StatusPill } from "../../shared/ui";

const ROVERX_SERVICE_UUID = "8f4d0001-4f4b-4e49-9e4f-454e49534f01";
const ROVERX_COMMAND_UUID = "8f4d0002-4f4b-4e49-9e4f-454e49534f01";

function linkState(active, connecting, errored) {
  if (active) return { tone: "live", text: "Connected", dot: true };
  if (connecting) return { tone: "warn", text: "Connecting", dot: true };
  if (errored) return { tone: "danger", text: "Error", dot: true };
  return { tone: "neutral", text: "Offline", dot: true };
}

export default function ConnectionScreen({
  state,
  connected,
  connect,
  disconnect,
  toggleDemo,
  arm,
  disarm,
  sendWifi,
  selectedRoverId,
  onNavigate,
}) {
  const [wifiSsid, setWifiSsid] = useState("");
  const [wifiPassword, setWifiPassword] = useState("");
  const [wifiBusy, setWifiBusy] = useState(false);
  const [wifiError, setWifiError] = useState("");
  const [bleBusy, setBleBusy] = useState(false);
  const [bleError, setBleError] = useState("");
  const [bleOk, setBleOk] = useState("");

  if (!selectedRoverId) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Transport & authority"
          title="Link"
          description="The command link is opened from a selected rover binding."
          meta={<StatusPill tone="danger" label="Locked" />}
        />
        <Panel className="p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-1">
              <h2 className="text-base font-semibold leading-snug text-ink">No rover selected</h2>
              <p className="max-w-prose text-xs leading-relaxed text-ink-muted">
                Select a rover in Fleet before opening the link. An unbound session must never hold
                command authority.
              </p>
            </div>
            <Button variant="primary" onClick={() => onNavigate?.("fleet")}>Open Fleet</Button>
          </div>
        </Panel>
      </div>
    );
  }

  const ready = connected && Boolean(selectedRoverId);
  const connecting = state.connectionStatus === "connecting";
  const errored = state.connectionStatus === "error";
  const telemetryLink = linkState(state.links.telemetry, connecting, errored);
  const commandLink = linkState(state.links.command, connecting, errored);
  const raw = state.telemetry?.raw ?? {};
  const battery = readNumber(raw, "BATTERY");
  const telemetryAge = state.telemetry ? formatAge(state.telemetry.ageMs, state.telemetry.receivedAt) : "—";
  const armed = state.safetyState === "MANUAL";

  let overallTone = "neutral";
  if (connected) overallTone = "live";
  else if (connecting) overallTone = "warn";
  else if (errored) overallTone = "danger";

  let overallDot = "bg-danger";
  if (connected) overallDot = "bg-live";
  else if (connecting) overallDot = "bg-accent";

  let safetyTone = "neutral";
  if (armed) safetyTone = "live";
  else if (state.safetyState === "FAULT") safetyTone = "danger";

  let roverPresence = "—";
  if (state.links.rover === true) roverPresence = "online";
  else if (state.links.rover === false) roverPresence = "offline";

  let connectLabel = "Connect";
  if (connecting) connectLabel = "Connecting…";
  else if (connected) connectLabel = "Disconnect";

  const sendWifiCredentials = async () => {
    if (!wifiSsid.trim() || !wifiPassword) {
      setWifiError("Enter both the WiFi SSID and password.");
      return;
    }
    setWifiBusy(true);
    setWifiError("");
    try {
      await sendWifi(wifiSsid, wifiPassword);
    } catch (error) {
      setWifiError(error instanceof Error ? error.message : "WiFi init failed.");
    } finally {
      setWifiBusy(false);
    }
  };

  const provisionOverBle = async () => {
    if (!wifiSsid.trim() || !wifiPassword) {
      setBleError("Enter both the WiFi SSID and password first.");
      return;
    }
    if (wifiSsid.includes(",") || wifiPassword.includes(",")) {
      setBleError("SSID and password cannot contain a comma.");
      return;
    }
    const frame = `WIFI,${wifiSsid.trim()},${wifiPassword}`;
    if (frame.length > 64) {
      setBleError("WiFi frame exceeds 64 bytes. Shorten the SSID/password.");
      return;
    }

    const bluetooth = navigator.bluetooth;

    if (!bluetooth?.requestDevice) {
      setBleError(
        "Web Bluetooth is not available in this browser. On iPhone/Safari use the nRF Connect app: connect to ROVERX, open service 8f4d0001-…, write 'WIFI,<ssid>,<password>' to characteristic 8f4d0002-…",
      );
      return;
    }

    setBleBusy(true);
    setBleError("");
    setBleOk("");
    let device = null;
    try {
      device = await bluetooth.requestDevice({
        filters: [{ services: [ROVERX_SERVICE_UUID] }],
        optionalServices: [ROVERX_SERVICE_UUID],
      });
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(ROVERX_SERVICE_UUID);
      const characteristic = await service.getCharacteristic(ROVERX_COMMAND_UUID);
      await characteristic.writeValue(new TextEncoder().encode(frame));
      setBleOk(
        "WiFi credentials sent over BLE. The rover will store them and rejoin the network. Re-arm required.",
      );
    } catch (error) {
      setBleError(error instanceof Error ? error.message : "BLE provisioning failed.");
    } finally {
      try {
        device?.gatt?.disconnect();
      } catch {
        // ignore
      }
      setBleBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Transport & authority"
        title="Link"
        description="The command link is opened from a selected rover binding."
        meta={
          <>
            <StatusPill tone={overallTone} label={connecting ? "Connecting…" : connected ? "Connected" : errored ? "Error" : "Offline"} dot />
            <StatusPill tone={state.links.telemetry ? "live" : "neutral"} label={`Telemetry ${telemetryLink.text}`} dot={false} />
            <StatusPill tone={state.links.command ? "live" : "neutral"} label={`Command ${commandLink.text}`} dot={false} />
          </>
        }
      />

      <Panel className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="micro-label">Overall link</div>
            <div className="mt-1 text-sm font-medium text-ink">{connecting ? "connecting" : connected ? "connected" : errored ? "error" : "disconnected"}</div>
          </div>
          <div className="flex gap-2">
            <Button variant={connected ? "stop" : "primary"} onClick={() => void (connected ? disconnect() : connect())} disabled={connecting}>
              {connectLabel}
            </Button>
          </div>
        </div>
        {errored && state.connectionError && <p className="mt-3 text-xs text-danger">{state.connectionError}</p>}
        <dl className="mt-4 grid gap-2 text-[11px] sm:grid-cols-2">
          <div className="flex justify-between gap-2"><dt className="text-ink-faint">Authorization</dt><dd className="data-value text-ink-muted">{state.authorized ? "Granted" : "Pending"}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-ink-faint">Safety state</dt><dd className="data-value text-ink-muted">{state.safetyState}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-ink-faint">Telemetry age</dt><dd className="data-value text-ink-muted">{telemetryAge}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-ink-faint">Rover presence</dt><dd className="data-value text-ink-muted">{roverPresence}</dd></div>
        </dl>
      </Panel>

      <Panel className="p-4">
        <PanelHeader
          eyebrow="Network provisioning"
          title="WiFi credentials"
          description="Provision the rover over BLE (works even when it is offline), or change its network over MQTT once it is online."
        />
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label="Network SSID" htmlFor="wifi-ssid">
            <Input id="wifi-ssid" value={wifiSsid} onChange={(event) => setWifiSsid(event.target.value)} placeholder="HomeWiFi" autoComplete="off" spellCheck={false} />
          </Field>
          <Field label="Network password" htmlFor="wifi-password">
            <Input id="wifi-password" type="password" value={wifiPassword} onChange={(event) => setWifiPassword(event.target.value)} placeholder="••••••••" autoComplete="off" spellCheck={false} />
          </Field>
        </div>
        <p className="mt-2 text-[11px] leading-relaxed text-ink-faint">
          SSID and password cannot contain a comma. Max 64 bytes total for the whole frame.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={bleBusy || !wifiSsid.trim() || !wifiPassword}
            onClick={() => void provisionOverBle()}
          >
            <Bluetooth size={13} />
            {bleBusy ? "Provisioning…" : "Provision over BLE"}
          </Button>
          <Button
            variant="primary"
            disabled={wifiBusy || !ready || !wifiSsid.trim() || !wifiPassword}
            onClick={() => void sendWifiCredentials()}
          >
            <Wifi size={13} />
            {wifiBusy ? "Sending…" : "Change over MQTT"}
          </Button>
        </div>
        {bleOk && <p className="mt-3 text-xs text-live">{bleOk}</p>}
        {bleError && <p role="alert" className="mt-3 text-xs text-danger">{bleError}</p>}
        {wifiError && <p role="alert" className="mt-3 text-xs text-danger">{wifiError}</p>}
        <p className="mt-3 text-[11px] leading-relaxed text-ink-faint">
          <strong>Provision over BLE</strong> works even when the rover is offline: it connects to the rover's
          Bluetooth (Chrome/Edge on desktop or Android) and sends the credentials directly. On iPhone/Safari,
          use the nRF Connect app instead — connect to <span className="font-mono">ROVERX</span>, open service
          <span className="font-mono"> 8f4d0001-…</span>, and write
          <span className="font-mono"> WIFI,&lt;ssid&gt;,&lt;password&gt;</span> to characteristic
          <span className="font-mono"> 8f4d0002-…</span>.<br />
          <strong>Change over MQTT</strong> requires the rover to already be online and disarmed.
        </p>
      </Panel>

      <Panel className="p-4">
        <PanelHeader
          eyebrow="Power"
          title="Battery"
          description="Reported by the rover when telemetry is live."
        />
        <div className="mt-4 flex items-baseline gap-2">
          <span className="text-3xl font-semibold text-ink">{battery === null ? "—" : battery.toFixed(2)}</span>
          <span className="text-xs text-ink-muted">V</span>
        </div>
      </Panel>
    </div>
  );
}
