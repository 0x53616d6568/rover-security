import { useCallback, useEffect, useState } from "react";
import { Bluetooth, Wifi } from "lucide-react";

import { connectRover, disconnectRover, getUserRovers } from "../rovers/management";
import type { ManagementUser, RoverBinding } from "../rovers/managementTypes";
import type { RoverPresence } from "../../app/useRoverPresence";
import { readNumber } from "../../shared/lib/readings";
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

type Props = {
  state: any;
  connected: boolean;
  connect: (roverId?: string) => Promise<void>;
  disconnect: () => Promise<void>;
  selectRover?: (roverId?: string) => Promise<void>;
  presence?: RoverPresence;
  toggleDemo?: () => void;
  arm?: () => void;
  disarm?: () => void;
  sendWifi: (ssid: string, password: string) => Promise<void>;
  selectedRoverId?: string;
  auth?: ManagementUser | null;
  onNavigate: (to: string) => void;
  onRoversChanged?: () => Promise<void>;
};

export default function ConnectionScreen({
  state,
  connected,
  connect,
  disconnect,
  selectRover,
  presence,
  sendWifi,
  selectedRoverId,
  auth,
  onNavigate,
  onRoversChanged,
}: Props) {
  const [wifiSsid, setWifiSsid] = useState("");
  const [wifiPassword, setWifiPassword] = useState("");
  const [wifiBusy, setWifiBusy] = useState(false);
  const [wifiError, setWifiError] = useState("");
  const [bleBusy, setBleBusy] = useState(false);
  const [bleError, setBleError] = useState("");
  const [bleOk, setBleOk] = useState("");

  const [rovers, setRovers] = useState<RoverBinding[]>([]);
  const [roversLoading, setRoversLoading] = useState(false);
  const [linkBusy, setLinkBusy] = useState(false);

  const refreshRovers = useCallback(async () => {
    if (!auth?.id) {
      setRovers([]);
      return;
    }
    setRoversLoading(true);
    try {
      const result = await getUserRovers(auth.id);
      setRovers(result?.rovers ?? []);
    } catch {
      setRovers([]);
    } finally {
      setRoversLoading(false);
    }
  }, [auth?.id]);

  useEffect(() => {
    void refreshRovers();
  }, [refreshRovers]);

  useEffect(() => {
    if (!roversLoading && rovers.length === 1 && !selectedRoverId) {
      void selectRover?.(rovers[0].roverId);
    }
  }, [roversLoading, rovers, selectedRoverId, selectRover]);

  const selectedRover = selectedRoverId ?? "";
  const presenceState: "online" | "offline" | "unknown" = state.demoMode
    ? state.links.command || state.links.telemetry
      ? "online"
      : "unknown"
    : presence?.known
      ? presence.rover
        ? "online"
        : "offline"
      : "unknown";
  const roverOnline = presenceState === "online";

  const handleSelectRover = async (roverId: string) => {
    const next = roverId || undefined;
    if (selectRover) {
      await selectRover(next);
    } else {
      if (connected) await disconnect();
      if (next) await connect(next);
    }
  };

  const handleConnect = async () => {
    if (!selectedRover) return;
    setLinkBusy(true);
    try {
      await connectRover(selectedRover, auth?.id);
      await connect(selectedRover);
      await refreshRovers();
      await onRoversChanged?.();
    } finally {
      setLinkBusy(false);
    }
  };

  const handleDisconnect = async () => {
    if (!selectedRover) {
      await disconnect();
      return;
    }
    setLinkBusy(true);
    try {
      await disconnectRover(selectedRover);
      await disconnect();
      await refreshRovers();
      await onRoversChanged?.();
    } finally {
      setLinkBusy(false);
    }
  };

  const ready = connected && Boolean(selectedRover);
  const connecting = state.connectionStatus === "connecting";
  const errored = state.connectionStatus === "error";
  const telemetryLink = linkState(state.links.telemetry, connecting, errored);
  const commandLink = linkState(state.links.command, connecting, errored);
  const raw = state.telemetry?.raw ?? {};
  const battery = readNumber(raw, "BATTERY");
  const telemetryAge = state.telemetry ? formatAge(state.telemetry.ageMs, state.telemetry.receivedAt) : "—";
  let overallTone: "live" | "warn" | "danger" | "neutral" = "neutral";
  if (connected) overallTone = "live";
  else if (connecting) overallTone = "warn";
  else if (errored) overallTone = "danger";

  const roverPresence = presenceState;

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

    const bluetooth = (navigator as { bluetooth?: any }).bluetooth;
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
        description="Select a rover, open the command link, and manage WiFi provisioning."
        meta={
          <>
            <StatusPill tone={overallTone} label={connecting ? "Connecting…" : connected ? "Connected" : errored ? "Error" : "Offline"} dot />
            <StatusPill tone={roverOnline ? "live" : presenceState === "offline" ? "danger" : "neutral"} label={`Rover ${presenceState}`} dot={false} />
            <StatusPill tone={state.links.telemetry ? "live" : "neutral"} label={`Telemetry ${telemetryLink.text}`} dot={false} />
            <StatusPill tone={state.links.command ? "live" : "neutral"} label={`Command ${commandLink.text}`} dot={false} />
          </>
        }
      />

      <Panel className="p-4">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Active rover" htmlFor="link-rover" className="min-w-0 flex-1">
            <select
              id="link-rover"
              value={selectedRover}
              onChange={(event) => void handleSelectRover(event.target.value)}
              className="h-10 w-full rounded-sm border border-line bg-bg-elevated px-3 text-sm text-ink"
            >
              <option value="">Choose a rover…</option>
              {rovers.map((r) => (
                <option key={r.roverId} value={r.roverId}>
                  Rover {r.roverId.slice(0, 8)}… ({r.macMask})
                </option>
              ))}
            </select>
          </Field>
          <Button
            variant="secondary"
            onClick={() => void refreshRovers()}
            disabled={roversLoading}
          >
            {roversLoading ? "Refreshing…" : "Refresh"}
          </Button>
          <Button
            variant={connected ? "stop" : "primary"}
            onClick={() => void (connected ? handleDisconnect() : handleConnect())}
            disabled={connecting || linkBusy || !selectedRover || (!connected && !roverOnline && !state.demoMode)}
          >
            {linkBusy ? "Working…" : connectLabel}
          </Button>
        </div>
        {errored && state.connectionError && <p className="mt-3 text-xs text-danger">{state.connectionError}</p>}
        {!roverOnline && !state.demoMode && selectedRover && !connected && (
          <p className="mt-3 text-xs text-ink-muted">
            Rover is {presenceState}. Connect is available only when rover presence is online.
          </p>
        )}
        {rovers.length === 0 && !roversLoading && (
          <p className="mt-3 text-xs text-ink-muted">
            No rovers bound to this account. <button type="button" className="text-accent underline" onClick={() => onNavigate?.("fleet")}>Open Fleet</button> to bind one.
          </p>
        )}
      </Panel>

      <Panel className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="micro-label">Overall link</div>
            <div className="mt-1 text-sm font-medium text-ink">{connecting ? "connecting" : connected ? "connected" : errored ? "error" : "disconnected"}</div>
          </div>
        </div>
        <dl className="mt-4 grid gap-2 text-[11px] sm:grid-cols-2">
          <div className="flex justify-between gap-2"><dt className="text-ink-faint">Authorization</dt><dd className="data-value text-ink-muted">{state.authorized ? "Granted" : "Pending"}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-ink-faint">Safety state</dt><dd className="data-value text-ink-muted">{state.safetyState}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-ink-faint">Telemetry age</dt><dd className="data-value text-ink-muted">{telemetryAge}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-ink-faint">Rover presence</dt><dd className="data-value text-ink-muted">{roverPresence}</dd></div>
        </dl>
        {!connected && !connecting && (
          <p className="mt-3 text-[11px] leading-relaxed text-ink-faint">
            {state.links.telemetry === false && state.links.command === false
              ? "Both MQTT links are offline. Check the rover is on WiFi and the backend env vars are set."
              : state.links.telemetry === false
                ? "Telemetry link is offline. The backend cannot reach the telemetry broker."
                : state.links.command === false
                  ? "Command link is offline. The backend cannot reach the command broker. Check ROVER_MQTT_COMMAND_* env vars in Render."
                  : "Select a rover and click Connect."}
          </p>
        )}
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
          <strong>Provision over BLE</strong> works even when the rover is offline. On iPhone/Safari,
          use the nRF Connect app instead.<br />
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
