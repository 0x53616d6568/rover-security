import type { BleAdapter, LinkStates } from "./types";

/**
 * Adapter backed by the API's MQTT service. The browser never sees broker
 * credentials: telemetry arrives over a same-origin SSE stream and commands
 * are validated/published by the server.
 */
export class BackendAdapter implements BleAdapter {
  readonly id = "backend";

  private eventSource: EventSource | null = null;
  private telemetryConnected = false;
  private commandConnected = false;
  private roverPresent?: boolean;
  private statusListeners = new Set<(raw: string, receivedAt: number) => void>();
  private connectionListeners = new Set<
    (connected: boolean, authorized: boolean, receivedAt: number) => void
  >();
  private linkListeners = new Set<(links: LinkStates) => void>();

  isSupported(): boolean {
    return typeof fetch !== "undefined";
  }

  supportMessage(): string {
    return "Backend-owned MQTT: telemetry stream plus a validated command endpoint.";
  }

  async connect(): Promise<void> {
    if (this.eventSource) return;
    if (typeof EventSource === "undefined") {
      throw new Error("Server-Sent Events are not supported by this browser.");
    }

    this.telemetryConnected = false;
    this.commandConnected = false;
    this.roverPresent = undefined;
    this.emitLinks();
    this.emitConnection();

    const source = new EventSource("/api/link/stream", { withCredentials: true });
    this.eventSource = source;

    source.addEventListener("links", (event) => {
      try {
        const links = JSON.parse((event as MessageEvent).data) as LinkStates;
        this.telemetryConnected = Boolean(links.telemetry);
        this.commandConnected = Boolean(links.command);
        this.roverPresent = links.rover;
        this.emitLinks();
        this.emitConnection();
      } catch {
        // Ignore a malformed status event; the next one will correct it.
      }
    });

    source.onmessage = (event) => {
      const raw = String(event.data ?? "");
      if (!raw) return;
      const receivedAt = Date.now();
      for (const listener of this.statusListeners) listener(raw, receivedAt);
    };

    source.onerror = () => {
      this.telemetryConnected = false;
      this.commandConnected = false;
      this.roverPresent = undefined;
      this.emitLinks();
      this.emitConnection();
    };

    await this.waitForOpen(source);
  }

  async disconnect(): Promise<void> {
    const source = this.eventSource;
    this.eventSource = null;
    source?.close();

    this.telemetryConnected = false;
    this.commandConnected = false;
    this.roverPresent = undefined;
    this.emitLinks();
    this.emitConnection();
  }

  async writeCommand(frame: string): Promise<void> {
    const response = await fetch("/api/link/command", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ frame }),
    });

    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      throw new Error(body?.error ?? `Command failed (${response.status}).`);
    }
  }

  onStatus(listener: (raw: string, receivedAt: number) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  onConnection(
    listener: (connected: boolean, authorized: boolean, receivedAt: number) => void,
  ): () => void {
    this.connectionListeners.add(listener);
    return () => this.connectionListeners.delete(listener);
  }

  onLinks(listener: (links: LinkStates) => void): () => void {
    this.linkListeners.add(listener);
    listener(this.currentLinks());
    return () => this.linkListeners.delete(listener);
  }

  private currentLinks(): LinkStates {
    return {
      telemetry: this.telemetryConnected,
      command: this.commandConnected,
      rover: this.roverPresent,
    };
  }

  private waitForOpen(source: EventSource): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        cleanup();
        reject(new Error("Rover link connection timed out."));
      }, 12000);

      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error("Rover link is unavailable."));
      };
      const cleanup = () => {
        window.clearTimeout(timer);
        source.removeEventListener("open", onOpen);
        source.removeEventListener("error", onError);
      };

      source.addEventListener("open", onOpen);
      source.addEventListener("error", onError);
    });
  }

  private emitLinks(): void {
    const links = this.currentLinks();
    for (const listener of this.linkListeners) listener(links);
  }

  private emitConnection(): void {
    const now = Date.now();
    // Only the command link authorizes motion; telemetry remains read-only.
    // Telemetry loss must not revoke command authority.
    const connected = this.commandConnected;
    for (const listener of this.connectionListeners) {
      listener(connected, this.commandConnected, now);
    }
  }
}
