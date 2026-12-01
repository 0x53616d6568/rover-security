import { useCallback, useEffect, useRef, useReducer } from "react";

import { BackendAdapter, DemoAdapter } from "../ble";
import type { BleAdapter } from "../ble/types";
import { clampAxis, encodeCommand, encodeWifi } from "../protocol/command";
import { parseTelemetry } from "../protocol/telemetry";
import type { CommandParams } from "../protocol/command";
import {
  appReducer,
  createEvent,
  initialState,
} from "./state";
import type { AppState } from "./state";

const SELECTED_ROVER_KEY = "roverx.selectedRoverId";
const IDLE_DISARM_TIMEOUT_MS = 120_000;
const DRIVE_ACTIVITY_THRESHOLD = 0.01;

function readSelectedRoverId() {
  try {
    return window.localStorage.getItem(SELECTED_ROVER_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function writeSelectedRoverId(roverId?: string) {
  try {
    if (roverId) window.localStorage.setItem(SELECTED_ROVER_KEY, roverId);
    else window.localStorage.removeItem(SELECTED_ROVER_KEY);
  } catch {
    // Ignore storage failures (private mode / quota).
  }
}

export function useRover() {
  const [state, dispatch] = useReducer(appReducer, undefined, () => {
    const base = initialState(false, true, "");
    const selectedRoverId = readSelectedRoverId();
    return selectedRoverId ? { ...base, selectedRoverId } : base;
  });
  const stateRef = useRef<AppState>(state);
  const adapterRef = useRef<BleAdapter | null>(null);
  const lastDriveActivityAtRef = useRef(0);
  const idleDisarmSentRef = useRef(false);
  const motionInhibitedRef = useRef(false);
  const commandQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingCommandCountRef = useRef(0);
  // Sequences are allocated synchronously and CMD writes are serialized;
  // the firmware rejects duplicate/regressing sequences with SAFE_STOP.
  const sequenceRef = useRef(0);

  const nextSequence = useCallback(() => {
    sequenceRef.current += 1;
    return sequenceRef.current;
  }, []);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    writeSelectedRoverId(state.selectedRoverId);
  }, [state.selectedRoverId]);

  // Recreate adapter when demo mode changes.
  useEffect(() => {
    const previous = adapterRef.current;
    if (previous) {
      void previous.disconnect().catch(() => undefined);
    }

    const adapter = state.demoMode ? new DemoAdapter() : new BackendAdapter();
    adapterRef.current = adapter;

    dispatch({
      type: "SET_SUPPORT",
      supported: adapter.isSupported(),
      message: adapter.supportMessage(),
    });

    const unsubStatus = adapter.onStatus((raw, receivedAt) => {
      const telemetry = parseTelemetry(raw, receivedAt);
      if (!telemetry) return;
      // The rover echoes its last accepted sequence. Adopt it so a reloaded or
      // reconnected app never sends a sequence the firmware has already seen.
      if (telemetry.lastSequence !== undefined) {
        sequenceRef.current = Math.max(sequenceRef.current, telemetry.lastSequence);
      }
      dispatch({ type: "STATUS_RECEIVED", telemetry });
    });
    const unsubConnection = adapter.onConnection((connected, authorized, receivedAt) => {
      dispatch({ type: "CONNECTION_CHANGED", connected, authorized, at: receivedAt });
    });
    const unsubLinks = adapter.onLinks((links) => {
      console.info("[useRover] links changed", links);
      dispatch({ type: "LINKS_CHANGED", links });
    });

    return () => {
      unsubStatus();
      unsubConnection();
      unsubLinks();
      void adapter.disconnect().catch(() => undefined);
      if (adapterRef.current === adapter) adapterRef.current = null;
    };
  }, [state.demoMode]);

  // Conservative handling of page visibility.
  useEffect(() => {
    const handleVisibility = () => {
      if (document.hidden && stateRef.current.safetyState === "MANUAL") {
        void stopSoftware("PAGE_HIDDEN");
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, []);

  const connect = useCallback(async (roverId?: string) => {
    const adapter = adapterRef.current;
    if (!adapter) return;
    // Fail closed: a command session must always be tied to a selected binding.
    const targetId = roverId ?? stateRef.current.selectedRoverId;
    if (!targetId) {
      dispatch({
        type: "PUSH_EVENT",
        event: createEvent("warn", "Select a rover in Fleet before connecting."),
      });
      return;
    }
    // Ignore repeat clicks while the browser chooser/GATT handshake is running.
    if (stateRef.current.connectionStatus === "connecting") return;
    dispatch({ type: "SELECT_ROVER", roverId: targetId });
    dispatch({ type: "SET_CONNECTION_STATUS", status: "connecting" });
    console.info("[useRover] connect: adapter", adapter.id, targetId);
    try {
      await adapter.connect();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Connection failed.";
      dispatch({ type: "CONNECTION_ERROR", message });
    }
  }, []);

  const disconnect = useCallback(async () => {
    const adapter = adapterRef.current;
    if (!adapter) return;
    console.info("[useRover] disconnect: adapter", adapter.id);
    try {
      await adapter.disconnect();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Disconnect failed.";
      dispatch({ type: "CONNECTION_ERROR", message });
    }
  }, []);

  const selectRover = useCallback(
    async (roverId?: string) => {
      const next = roverId?.trim() || undefined;
      const current = stateRef.current;
      if (current.selectedRoverId === next) return;
      if (current.connectionStatus === "connected" || current.connectionStatus === "connecting") {
        await disconnect();
      }
      dispatch({ type: "SELECT_ROVER", roverId: next });
    },
    [disconnect],
  );

  const sendCommand = useCallback((params: CommandParams) => {
    const adapter = adapterRef.current;
    if (!adapter) return Promise.resolve();
    const frame = encodeCommand(params);
    pendingCommandCountRef.current += 1;
    const write = commandQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        await adapter.writeCommand(frame);
        dispatch({ type: "COMMAND_SENT", sequence: params.sequence, frame, at: Date.now() });
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "Command failed.";
        dispatch({ type: "CONNECTION_ERROR", message });
      })
      .finally(() => {
        pendingCommandCountRef.current -= 1;
      });
    commandQueueRef.current = write;
    return write;
  }, []);

  const sendWifi = useCallback(async (ssid: string, password: string) => {
    const adapter = adapterRef.current;
    if (!adapter || !stateRef.current.selectedRoverId) return;
    const frame = encodeWifi(ssid, password);
    console.info("[useRover] sendWifi frame", frame);
    try {
      await adapter.writeCommand(frame);
      dispatch({
        type: "PUSH_EVENT",
        event: createEvent(
          "info",
          `WiFi init sent for network "${ssid.trim()}". The rover will store and rejoin it.`,
        ),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "WiFi init failed.";
      dispatch({ type: "CONNECTION_ERROR", message });
    }
  }, []);

  const arm = useCallback(async () => {
    const current = stateRef.current;
    if (!current.supported || !current.selectedRoverId || current.connectionStatus !== "connected" || current.safetyState === "FAULT") {
      dispatch({ type: "PUSH_EVENT", event: createEvent("warn", "Arming requires a connected, non-faulted rover.") });
      return;
    }
    dispatch({ type: "SET_ARM_PENDING", pending: true });
    motionInhibitedRef.current = false;
    lastDriveActivityAtRef.current = Date.now();
    idleDisarmSentRef.current = false;
    const sequence = nextSequence();
    await sendCommand({ sequence, arm: true, forward: 0, turn: 0, stop: false });
    dispatch({ type: "SET_ARM_PENDING", pending: false });
  }, [nextSequence, sendCommand]);

  const disarm = useCallback(async () => {
    motionInhibitedRef.current = true;
    dispatch({ type: "AXES_CHANGED", axes: { forward: 0, turn: 0 }, active: false });
    const sequence = nextSequence();
    await sendCommand({ sequence, arm: false, forward: 0, turn: 0, stop: false });
  }, [dispatch, nextSequence, sendCommand]);

  const stopSoftware = useCallback(
    async (reason = "SOFTWARE_STOP") => {
      motionInhibitedRef.current = true;
      dispatch({ type: "AXES_CHANGED", axes: { forward: 0, turn: 0 }, active: false });
      const sequence = nextSequence();
      await sendCommand({ sequence, arm: false, forward: 0, turn: 0, stop: true });
      dispatch({ type: "PUSH_EVENT", event: createEvent("warn", `${reason}: software stop sent.`) });
    },
    [dispatch, nextSequence, sendCommand],
  );

  const stop = useCallback(async () => {
    await stopSoftware("SOFTWARE_STOP");
  }, [stopSoftware]);

  const setAxes = useCallback(
    (forward: number, turn: number, active: boolean) => {
      if (motionInhibitedRef.current) return;
      const clamped = { forward: clampAxis(forward), turn: clampAxis(turn) };
      const current = stateRef.current;
      const unchanged =
        active === current.joystickActive &&
        Math.abs(clamped.forward - current.axes.forward) < 0.01 &&
        Math.abs(clamped.turn - current.axes.turn) < 0.01;
      if (unchanged) return;

      // Movement writes are owned by the cadence loop below. Releasing the
      // stick queues a neutral frame without waiting for the next cadence tick.
      dispatch({ type: "AXES_CHANGED", axes: clamped, active });
      if (!active && current.safetyState === "MANUAL") {
        const sequence = nextSequence();
        void sendCommand({ sequence, arm: true, forward: 0, turn: 0, stop: false });
      }
    },
    [nextSequence, sendCommand],
  );

  // Keep active motion alive, but explicitly disarm a neutral session after
  // two minutes instead of relying on the moving-command deadman.
  useEffect(() => {
    if (state.safetyState !== "MANUAL") return;
    lastDriveActivityAtRef.current = Date.now();
    idleDisarmSentRef.current = false;
    const id = window.setInterval(() => {
      const current = stateRef.current;
      if (current.safetyState !== "MANUAL" || motionInhibitedRef.current) return;
      if (idleDisarmSentRef.current) return;

      const now = Date.now();
      const driveActive =
        Math.abs(current.axes.forward) > DRIVE_ACTIVITY_THRESHOLD ||
        Math.abs(current.axes.turn) > DRIVE_ACTIVITY_THRESHOLD;
      if (driveActive) {
        lastDriveActivityAtRef.current = now;
      } else if (now - lastDriveActivityAtRef.current >= IDLE_DISARM_TIMEOUT_MS) {
        idleDisarmSentRef.current = true;
        void disarm();
        return;
      }

      // Do not queue stale joystick snapshots behind a slow network publish.
      // The next tick will send the latest axes after the current write settles.
      if (pendingCommandCountRef.current > 0 || !adapterRef.current) return;

      const sequence = nextSequence();
      const frameParams: CommandParams = {
        sequence,
        arm: true,
        forward: current.axes.forward,
        turn: current.axes.turn,
        stop: false,
      };
      void sendCommand(frameParams);
    }, 150);
    return () => {
      window.clearInterval(id);
      idleDisarmSentRef.current = false;
    };
  }, [disarm, nextSequence, state.safetyState]);

  const toggleDemo = useCallback(() => {
    dispatch({ type: "SET_DEMO_MODE", enabled: !stateRef.current.demoMode });
  }, []);

  const clearError = useCallback(() => {
    dispatch({ type: "CLEAR_CONNECTION_ERROR" });
  }, []);

  return {
    state,
    dispatch,
    connect,
    disconnect,
    selectRover,
    arm,
    disarm,
    stop,
    setAxes,
    toggleDemo,
    clearError,
    sendWifi,
  };
}