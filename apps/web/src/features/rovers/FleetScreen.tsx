import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, Bluetooth, LogOut, Plus, Radar, RadioTower, Trash2 } from "lucide-react";

import {
  connectRover,
  createManagedUser,
  deleteManagedUser,
  disconnectRover,
  getUsers,
  getUserRovers,
  addRover,
  deleteRover,
  updateManagedUser,
} from "./management";
import type { RoverPresence } from "../../app/useRoverPresence";
import type { ManagementUser, UserRole } from "./managementTypes";
import type { RoverBinding } from "./managementTypes";
import {
  Button,
  EmptyState,
  Field,
  Input,
  PageHeader,
  StatusPill,
} from "../../shared/ui";

type Props = {
  connect: (roverId?: string) => Promise<void>;
  disconnect: () => Promise<void>;
  selectRover?: (roverId?: string) => Promise<void>;
  state: {
    selectedRoverId?: string;
    connectionStatus: string;
    links: { telemetry: boolean; command: boolean };
    demoMode?: boolean;
  };
  presence?: RoverPresence;
  auth: ManagementUser;
  onLogout: () => Promise<void>;
  onNavigate: (to: string) => void;
  onRoversChanged?: () => Promise<void>;
};

const ROVERX_SERVICE_UUID = "8f4d0001-4f4b-4e49-9e4f-454e49534f01";

const roleLabel: Record<UserRole, string> = {
  superadmin: "Superadmin",
  admin: "Admin",
  user: "User",
};

function roleTone(role: UserRole) {
  if (role === "superadmin") return "warn" as const;
  if (role === "admin") return "info" as const;
  return "neutral" as const;
}

function shortId(id: string) {
  return id.length > 10 ? `${id.slice(0, 8)}…` : id;
}

type UserRowProps = {
  user: ManagementUser;
  roverCount: number;
  canManage: boolean;
  canRoleChange: boolean;
  busy: boolean;
  onRename: (name: string) => Promise<void>;
  onDelete: () => Promise<void>;
  onRoleChange: (role: UserRole) => Promise<void>;
};

function UserRow({
  user,
  roverCount,
  canManage,
  canRoleChange,
  busy,
  onRename,
  onDelete,
  onRoleChange,
}: UserRowProps) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(user.name);

  const save = async () => {
    if (name.trim().length < 2) return;
    await onRename(name.trim());
    setEditing(false);
  };

  return (
    <div className="flex flex-col gap-3 border-b border-line py-3 last:border-b-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 truncate text-sm font-medium text-ink">{user.name}</span>
          <StatusPill tone={roleTone(user.role)} label={roleLabel[user.role]} dot={false} />
          <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-ink-faint">
            {roverCount} rover{roverCount === 1 ? "" : "s"}
          </span>
        </div>
        <div className="mt-1 font-mono text-[10px] text-ink-faint">id {shortId(user.id)}</div>
      </div>

      {canManage && (
        <div className="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
          {editing ? (
            <>
              <Input value={name} onChange={(event) => setName(event.target.value)} className="h-8 w-full text-xs sm:w-40" />
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void save()}>Save</Button>
              <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setName(user.name); }}>Cancel</Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(true)}>Rename</Button>
              {canRoleChange && (
                <select
                  aria-label={`Role for ${user.name}`}
                  value={user.role}
                  disabled={busy}
                  onChange={(event) => void onRoleChange(event.target.value as UserRole)}
                  className="h-8 rounded-sm border border-line bg-bg-elevated px-2 text-xs text-ink-muted"
                >
                  <option value="admin">Admin</option>
                  <option value="user">User</option>
                </select>
              )}
              <Button
                size="sm"
                variant="stop"
                disabled={busy}
                onClick={() => void onDelete()}
                aria-label={`Delete ${user.name}`}
              >
                <Trash2 size={12} />
                Delete
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

type RoverCardProps = {
  rover: RoverBinding;
  ownerName: string;
  driveable: boolean;
  selected: boolean;
  connecting: boolean;
  presenceState: "online" | "offline" | "unknown";
  error?: string;
  onOpen: () => void;
};

function RoverCard({
  rover,
  ownerName,
  driveable,
  selected,
  connecting,
  presenceState,
  error,
  onOpen,
}: RoverCardProps) {
  const leaseActive = rover.activeConnection || rover.connectionCount > 0;
  const online = presenceState === "online";
  const canOpen = driveable && online && !connecting;
  let actionLabel = "View only";
  if (driveable) {
    if (connecting) actionLabel = "Initialising link…";
    else if (!online) actionLabel = presenceState === "unknown" ? "Presence unknown" : "Rover offline";
    else actionLabel = "Click to open cockpit";
  }
  const presenceTone = online ? "live" : presenceState === "offline" ? "danger" : "neutral";
  const presenceLabel = online ? "Online" : presenceState === "offline" ? "Offline" : "Unknown";
  return (
    <button
      type="button"
      onClick={canOpen ? onOpen : undefined}
      disabled={!canOpen}
      className={`group w-full rounded-md border p-4 text-left transition-colors ${
        online ? "border-live-line bg-live-soft" : "border-line bg-surface-2 hover:border-line-strong hover:bg-surface-3"
      } ${canOpen ? "cursor-pointer" : "cursor-default"}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <RadioTower size={15} className={online ? "shrink-0 text-live" : "shrink-0 text-ink-faint"} />
          <span className="data-value min-w-0 truncate text-sm text-ink">{rover.macMask}</span>
          {selected && <StatusPill tone="live" label="Selected" className="shrink-0" />}
        </div>
        <StatusPill tone={presenceTone} label={presenceLabel} className="shrink-0" />
      </div>

      <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 font-mono text-[10px] uppercase leading-tight tracking-[0.08em] text-ink-faint sm:grid-cols-4">
        <span className="min-w-0">Presence <span className={online ? "text-live" : presenceState === "offline" ? "text-danger" : "text-ink-muted"}>{presenceLabel.toLowerCase()}</span></span>
        <span className="min-w-0">Lease {leaseActive ? "active" : "idle"}</span>
        <span className="min-w-0">Id {shortId(rover.roverId)}</span>
        <span className="min-w-0 wrap-anywhere">For {ownerName}</span>
      </div>

      <div className="mt-3 flex items-center justify-between gap-3 border-t border-line pt-3">
        <span className="min-w-0 truncate font-mono text-[10px] uppercase tracking-[0.1em] text-ink-faint">
          {actionLabel}
        </span>
        {canOpen && <ArrowRight size={14} className="text-accent transition-transform group-hover:translate-x-0.5" />}
      </div>

      {error && <p className="mt-2 text-xs text-danger">{error}</p>}
    </button>
  );
}

export default function FleetScreen({
  connect,
  disconnect,
  state,
  presence,
  auth,
  onLogout,
  onNavigate,
  onRoversChanged,
}: Props) {
  const [users, setUsers] = useState<ManagementUser[]>([]);
  const [roversByUser, setRoversByUser] = useState<Record<string, RoverBinding[]>>({});
  const [accountName, setAccountName] = useState("");
  const [accountPassword, setAccountPassword] = useState("");
  const [accountRole, setAccountRole] = useState<"admin" | "user">(auth.role === "superadmin" ? "admin" : "user");
  const [targetUserId, setTargetUserId] = useState("");
  const [mac, setMac] = useState("");
  const [busy, setBusy] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState("");
  const [wifiSsid, setWifiSsid] = useState("");
  const [wifiPassword, setWifiPassword] = useState("");
  const [bleBusy, setBleBusy] = useState(false);
  const [bleError, setBleError] = useState("");
  const [bleOk, setBleOk] = useState("");

  const isSuper = auth.role === "superadmin";
  const isManager = isSuper || auth.role === "admin";

  const refreshUsers = useCallback(async () => {
    const next = await getUsers();
    setUsers(next);
    return next;
  }, []);

  const refreshRovers = useCallback(async (userId: string) => {
    const data = await getUserRovers(userId);
    setRoversByUser((previous) => ({ ...previous, [userId]: data.rovers ?? [] }));
  }, []);

  const refreshAll = useCallback(async () => {
    const next = await refreshUsers();
    await Promise.all(next.map((user) => refreshRovers(user.id)));
    return next;
  }, [refreshRovers, refreshUsers]);

  useEffect(() => {
    void refreshAll().catch((error) => setErrors({ global: error.message }));
  }, [refreshAll]);

  const visibleUsers = useMemo(
    () => users.filter((user) => isManager || user.id === auth.id),
    [users, isManager, auth.id],
  );

  const manageableUsers = useMemo(
    () =>
      visibleUsers.filter(
        (user) =>
          user.id !== auth.id &&
          (isSuper || (auth.role === "admin" && user.role === "user")),
      ),
    [visibleUsers, auth.id, auth.role, isSuper],
  );

  const accountRows = useMemo(
    () => (isSuper ? users.filter((user) => user.id !== auth.id) : manageableUsers),
    [isSuper, users, auth.id, manageableUsers],
  );

  const roverCountFor = (userId: string) => roversByUser[userId]?.length ?? 0;
  const allRovers = visibleUsers.flatMap((user) =>
    (roversByUser[user.id] ?? []).map((rover) => ({ rover, user })),
  );
  const roverPresenceState: "online" | "offline" | "unknown" = state.demoMode
    ? state.links.command || state.links.telemetry
      ? "online"
      : "unknown"
    : presence?.known
      ? presence.rover
        ? "online"
        : "offline"
      : "unknown";

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    setErrors((previous) => ({ ...previous, [key]: "" }));
    try {
      await action();
    } catch (error) {
      setErrors((previous) => ({ ...previous, [key]: error instanceof Error ? error.message : "Request failed." }));
    } finally {
      setBusy("");
    }
  };

  const createAccount = () =>
    run("create-account", async () => {
      await createManagedUser({
        name: accountName,
        password: accountPassword,
        role: isSuper ? accountRole : "user",
      });
      setAccountName("");
      setAccountPassword("");
      await refreshAll();
    });

  const renameAccount = (user: ManagementUser, name: string) =>
    run(`rename-${user.id}`, async () => {
      await updateManagedUser(user.id, { name });
      await refreshAll();
    });

  const deleteAccount = (user: ManagementUser) =>
    run(`delete-${user.id}`, async () => {
      if (!window.confirm(`Delete ${user.name}? Their rover bindings will also be removed.`)) return;
      await deleteManagedUser(user.id);
      await refreshAll();
    });

  const changeRole = (user: ManagementUser, role: UserRole) =>
    run(`role-${user.id}`, async () => {
      await updateManagedUser(user.id, { role: role === "admin" ? "admin" : "user" });
      await refreshAll();
    });

  const assignRover = () =>
    run("assign", async () => {
      if (!targetUserId) throw new Error("Choose an account first.");
      await addRover(targetUserId, mac);
      setMac("");
      await refreshRovers(targetUserId);
    });

  const scanForRover = async () => {
    if (!targetUserId) {
      setScanError("Choose an account to assign the rover to first.");
      return;
    }
    setScanning(true);
    setScanError("");
    try {
      const bluetooth = (navigator as unknown as {
        bluetooth?: { requestDevice: (options: unknown) => Promise<{ id?: string }> };
      }).bluetooth;
      if (!bluetooth?.requestDevice) throw new Error("Web Bluetooth is not supported in this browser.");
      const device = await bluetooth.requestDevice({
        filters: [{ services: [ROVERX_SERVICE_UUID] }],
        optionalServices: [ROVERX_SERVICE_UUID],
      });
      const mac = typeof device?.id === "string" ? device.id : "";
      if (!mac) throw new Error("Selected rover did not expose a device identifier.");
      await addRover(targetUserId, mac);
      setMac("");
      await refreshRovers(targetUserId);
    } catch (error) {
      setScanError(error instanceof Error ? error.message : "Rover scan failed.");
    } finally {
      setScanning(false);
    }
  };

  const provisionWifiOverBle = async () => {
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

    const bluetooth = (navigator as unknown as {
      bluetooth?: {
        requestDevice: (options: unknown) => Promise<{
          gatt?: {
            connect: () => Promise<{
              getPrimaryService: (uuid: string) => Promise<{
                getCharacteristic: (uuid: string) => Promise<{
                  writeValue: (data: BufferSource) => Promise<void>;
                }>;
              }>;
            }>;
            disconnect: () => void;
          };
        }>;
      };
    }).bluetooth;

    if (!bluetooth?.requestDevice) {
      setBleError(
        "Web Bluetooth is not available in this browser. On iPhone/Safari use the nRF Connect app: connect to ROVERX, open service 8f4d0001-…, write 'WIFI,<ssid>,<password>' to characteristic 8f4d0002-…",
      );
      return;
    }

    setBleBusy(true);
    setBleError("");
    setBleOk("");
    let device: { gatt?: { connect: () => Promise<any>; disconnect: () => void } } | null = null;
    try {
      device = await bluetooth.requestDevice({
        filters: [{ services: [ROVERX_SERVICE_UUID] }],
        optionalServices: [ROVERX_SERVICE_UUID],
      });
      const server = await device.gatt!.connect();
      const service = await server.getPrimaryService(ROVERX_SERVICE_UUID);
      const characteristic = await service.getCharacteristic("8f4d0002-4f4b-4e49-9e4f-454e49534f01");
      await characteristic.writeValue(new TextEncoder().encode(frame));
      setBleOk("WiFi credentials sent over BLE. The rover will store them and rejoin the network. Then click Open cockpit.");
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

  const unassignRover = (user: ManagementUser, rover: RoverBinding) =>
    run(`unassign-${rover.roverId}`, async () => {
      await deleteRover(user.id, rover.roverId);
      await refreshRovers(user.id);
    });

  const openCockpit = (rover: RoverBinding) =>
    run(`open-${rover.roverId}`, async () => {
      if (roverPresenceState !== "online") {
        throw new Error("Rover is not online. Wait for rover presence before opening the cockpit.");
      }
      await connectRover(rover.roverId, rover.userId);
      await connect(rover.roverId);
      await refreshRovers(rover.userId);
      await onRoversChanged?.();
      onNavigate("control");
    });

  const leaveCockpit = (rover: RoverBinding) =>
    run(`leave-${rover.roverId}`, async () => {
      await disconnectRover(rover.roverId);
      if (state.selectedRoverId === rover.roverId) {
        await disconnect();
      }
      await refreshRovers(rover.userId);
      await onRoversChanged?.();
    });

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Fleet & access"
        title="Fleet"
        description="Manage who can access the console, bind rovers to accounts, and open a live cockpit from the rover card itself."
        meta={
          <>
            <StatusPill tone={roleTone(auth.role)} label={roleLabel[auth.role]} dot={false} />
            <StatusPill tone="neutral" label={`${visibleUsers.length} account${visibleUsers.length === 1 ? "" : "s"}`} dot={false} />
            <StatusPill tone="neutral" label={`${allRovers.length} rover${allRovers.length === 1 ? "" : "s"}`} dot={false} />
          </>
        }
        actions={
          <Button variant="ghost" size="sm" onClick={() => void onLogout()}>
            <LogOut size={13} />
            Sign out
          </Button>
        }
      />

      {errors.global && <p className="rounded-md border border-danger-line bg-danger-soft px-4 py-3 text-xs text-danger">{errors.global}</p>}

      <section className="space-y-4">
        <div className="space-y-1">
          <div className="micro-label">WiFi provisioning</div>
          <h2 className="text-sm font-semibold leading-snug text-ink">Provision rover WiFi over BLE</h2>
          <p className="max-w-prose text-xs leading-relaxed text-ink-muted">
            Works even when the rover is offline. The rover must be powered and advertising as ROVERX.
            After provisioning, it joins the network and the dashboard can connect over MQTT.
          </p>
        </div>
        <div className="grid gap-3 border-t border-line pt-4 sm:grid-cols-2">
          <Field label="Network SSID" htmlFor="prov-ssid" className="min-w-0">
            <Input id="prov-ssid" value={wifiSsid} onChange={(event) => setWifiSsid(event.target.value)} placeholder="HomeWiFi" autoComplete="off" spellCheck={false} />
          </Field>
          <Field label="Network password" htmlFor="prov-password" className="min-w-0">
            <Input id="prov-password" type="password" value={wifiPassword} onChange={(event) => setWifiPassword(event.target.value)} placeholder="••••••••" autoComplete="off" spellCheck={false} />
          </Field>
        </div>
        <p className="text-[11px] leading-relaxed text-ink-faint">
          SSID and password cannot contain a comma. Max 64 bytes total for the whole frame.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" disabled={bleBusy || !wifiSsid.trim() || !wifiPassword} onClick={() => void provisionWifiOverBle()}>
            <Bluetooth size={13} />
            {bleBusy ? "Provisioning…" : "Provision over BLE"}
          </Button>
        </div>
        {bleOk && <p className="text-xs text-live">{bleOk}</p>}
        {bleError && <p role="alert" className="text-xs text-danger">{bleError}</p>}
        <p className="text-[11px] leading-relaxed text-ink-faint">
          On iPhone/Safari (no Web Bluetooth), use the nRF Connect app: connect to <span className="font-mono">ROVERX</span>,
          open service <span className="font-mono">8f4d0001-…</span>, and write
          <span className="font-mono"> WIFI,&lt;ssid&gt;,&lt;password&gt;</span> to characteristic
          <span className="font-mono"> 8f4d0002-…</span>.
        </p>
      </section>

      {isManager && (
        <section className="space-y-4">
          <div className="space-y-1">
            <div className="micro-label">{isSuper ? "Access control" : "Team"}</div>
            <h2 className="text-sm font-semibold leading-snug text-ink">
              {isSuper ? "Administrators & accounts" : "Managed users"}
            </h2>
            <p className="max-w-prose text-xs leading-relaxed text-ink-muted">
              {isSuper
                ? "Create administrators, promote or demote accounts, and remove access."
                : "Create the users who will drive your rovers. You can rename or remove them."}
            </p>
          </div>

          <div className="grid gap-3 border-t border-line pt-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_auto] sm:items-start">
            <Field label={isSuper ? "Account name" : "User name"} htmlFor="new-account-name" className="min-w-0">
              <Input id="new-account-name" value={accountName} onChange={(event) => setAccountName(event.target.value)} />
            </Field>
            <Field label="Password" htmlFor="new-account-password" hint="At least 8 characters." className="min-w-0">
              <Input id="new-account-password" type="password" value={accountPassword} onChange={(event) => setAccountPassword(event.target.value)} />
            </Field>
            {isSuper && (
              <Field label="Role" htmlFor="new-account-role" className="min-w-0">
                <select
                  id="new-account-role"
                  value={accountRole}
                  onChange={(event) => setAccountRole(event.target.value as "admin" | "user")}
                  className="h-10 rounded-sm border border-line bg-bg-elevated px-3 text-sm text-ink"
                >
                  <option value="admin">Admin</option>
                  <option value="user">User</option>
                </select>
              </Field>
            )}
            <Button
              variant="primary"
              className="sm:mt-[21px]"
              disabled={busy === "create-account" || accountName.trim().length < 2 || accountPassword.length < 8}
              onClick={() => void createAccount()}
            >
              <Plus size={13} />
              {busy === "create-account" ? "Creating…" : "Create account"}
            </Button>
          </div>
          {errors["create-account"] && <p className="text-xs text-danger">{errors["create-account"]}</p>}

          <div className="border-t border-line">
            {accountRows.length === 0 ? (
              <EmptyState title="No managed accounts yet" description="Create an account above to start assigning rovers." />
            ) : (
              accountRows.map((user) => (
                <UserRow
                  key={user.id}
                  user={user}
                  roverCount={roverCountFor(user.id)}
                  canManage
                  canRoleChange={isSuper}
                  busy={busy.startsWith(`rename-${user.id}`) || busy.startsWith(`role-${user.id}`) || busy.startsWith(`delete-${user.id}`)}
                  onRename={(name) => renameAccount(user, name)}
                  onDelete={() => deleteAccount(user)}
                  onRoleChange={(role) => changeRole(user, role)}
                />
              ))
            )}
          </div>
        </section>
      )}

      {isManager && manageableUsers.length > 0 && (
        <section className="space-y-4">
          <div className="space-y-1">
            <div className="micro-label">Assignment</div>
            <h2 className="text-sm font-semibold leading-snug text-ink">Bind a rover</h2>
            <p className="max-w-prose text-xs leading-relaxed text-ink-muted">
              The MAC is encrypted by the API and shown masked. The assigned account is the only one allowed to drive it.
            </p>
          </div>
          <div className="grid gap-3 border-t border-line pt-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-start">
            <Field label="Assign to" htmlFor="assign-user" className="min-w-0">
              <select
                id="assign-user"
                value={targetUserId}
                onChange={(event) => setTargetUserId(event.target.value)}
                className="h-10 rounded-sm border border-line bg-bg-elevated px-3 text-sm text-ink"
              >
                <option value="">Choose an account…</option>
                {manageableUsers.map((user) => (
                  <option key={user.id} value={user.id}>{user.name} ({roleLabel[user.role]})</option>
                ))}
              </select>
            </Field>
            <Field label="MAC address" htmlFor="assign-mac" hint="AA:BB:CC:DD:EE:FF" className="min-w-0">
              <Input id="assign-mac" value={mac} onChange={(event) => setMac(event.target.value)} placeholder="AA:BB:CC:DD:EE:FF" className="font-mono" />
            </Field>
            <Button variant="secondary" className="sm:mt-[21px]" disabled={busy === "assign" || !targetUserId || !mac.trim()} onClick={() => void assignRover()}>
              {busy === "assign" ? "Binding…" : "Add rover"}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              disabled={scanning || busy === "assign" || !targetUserId}
              onClick={() => void scanForRover()}
            >
              <Radar size={13} />
              {scanning ? "Scanning…" : "Scan for Rover"}
            </Button>
          </div>
          {scanError && <p className="text-xs text-danger">{scanError}</p>}
          {errors.assign && <p className="text-xs text-danger">{errors.assign}</p>}
        </section>
      )}

      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b border-line pb-3">
          <div className="min-w-0 space-y-1">
            <div className="micro-label">Live fleet</div>
            <h2 className="text-sm font-semibold leading-snug text-ink">
              {isManager ? "All visible rovers" : "My rovers"}
            </h2>
            <p className="max-w-prose text-xs leading-relaxed text-ink-muted">
              {isManager
                ? "Rover state for every account you can see. Only the assigned account can open the cockpit."
                : "Click a rover to initialise the command link and enter the cockpit."}
            </p>
          </div>
          {state.selectedRoverId && (
            <Button variant="secondary" size="sm" onClick={() => void disconnect()}>
              Close active link
            </Button>
          )}
        </div>

        <div className="space-y-4">
          {allRovers.length === 0 ? (
            <EmptyState title="No rovers bound yet" description={isManager ? "Bind a rover to an account above." : "An admin must assign a rover to your account."} />
          ) : (
            visibleUsers.map((user) => {
              const rovers = roversByUser[user.id] ?? [];
              if (rovers.length === 0) return null;
              return (
                <div key={user.id} className="space-y-2">
                  <div className="flex min-w-0 items-center justify-between gap-3">
                    <span className="micro-label min-w-0 truncate">{isManager ? user.name : "Assigned to you"}</span>
                    <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.1em] text-ink-faint">{rovers.length} rover{rovers.length === 1 ? "" : "s"}</span>
                  </div>
                  <div className="grid gap-3 lg:grid-cols-2 xl:grid-cols-3">
                    {rovers.map((rover) => {
                      const leaseActive = rover.activeConnection || rover.connectionCount > 0;
                      const selected = state.selectedRoverId === rover.roverId;
                      return (
                      <div key={rover.roverId} className="space-y-2">
                        <RoverCard
                          rover={rover}
                          ownerName={user.name}
                          driveable={rover.userId === auth.id}
                          selected={selected}
                          connecting={busy === `open-${rover.roverId}`}
                          presenceState={roverPresenceState}
                          error={errors[`open-${rover.roverId}`]}
                          onOpen={() => void openCockpit(rover)}
                        />
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          {isManager && manageableUsers.some((candidate) => candidate.id === user.id) && (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy === `unassign-${rover.roverId}`}
                              onClick={() => void unassignRover(user, rover)}
                              aria-label={`Unassign ${rover.macMask}`}
                            >
                              <Trash2 size={12} />
                              Unassign
                            </Button>
                          )}
                          {leaseActive && rover.userId === auth.id && (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy === `leave-${rover.roverId}`}
                              onClick={() => void leaveCockpit(rover)}
                            >
                              {selected && state.connectionStatus === "connected" ? "Disconnect this rover" : "Release lease"}
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
