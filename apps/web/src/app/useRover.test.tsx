import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DemoAdapter } from "../ble";
import { useRover } from "./useRover";

async function connectDemo(roverId = "test-rover-id") {
  const hook = renderHook(() => useRover());
  act(() => hook.result.current.toggleDemo());
  await act(async () => {
    await hook.result.current.connect(roverId);
  });
  return hook;
}

describe("useRover (demo transport)", () => {
  beforeEach(() => {
    window.localStorage.removeItem("roverx.selectedRoverId");
  });
  it("reports the MQTT transport and refuses to arm while disconnected", async () => {
    const { result } = renderHook(() => useRover());

    expect(result.current.state.supported).toBe(true);
    expect(result.current.state.supportMessage).toContain("MQTT");

    await act(async () => {
      await result.current.arm();
    });

    expect(result.current.state.safetyState).toBe("DISARMED");
    expect(result.current.state.events[0]?.message).toContain("connected, non-faulted rover");
  });

  it("connects, requires arming, drives, and stops", async () => {
    const { result, unmount } = await connectDemo();

    expect(result.current.state.connectionStatus).toBe("connected");
    expect(result.current.state.authorized).toBe(true);
    expect(result.current.state.links).toEqual({ telemetry: true, command: true });
    expect(result.current.state.safetyState).toBe("DISARMED");

    await act(async () => {
      await result.current.arm();
    });
    expect(result.current.state.safetyState).toBe("MANUAL");

    act(() => {
      result.current.setAxes(0.5, -0.25, true);
      result.current.setAxes(0.6, -0.3, true);
      result.current.setAxes(0, 0, false);
    });

    await waitFor(() => {
      expect(result.current.state.safetyState).toBe("MANUAL");
      expect(result.current.state.lastSequence).toBe(4);
    });
    expect(result.current.state.events.some((event) => event.message.includes("REJECT_SEQUENCE"))).toBe(
      false,
    );

    await act(async () => {
      await result.current.stop();
    });
    expect(result.current.state.safetyState).toBe("DISARMED");
    expect(result.current.state.lastCommand?.frame).toMatch(/^CMD,1,\d+,0,0\.000,0\.000,1$/);

    unmount();
  });

  it("pauses keepalives and clears axes when disarm is requested", async () => {
    const { result, unmount } = await connectDemo();
    await act(async () => {
      await result.current.arm();
    });
    act(() => result.current.setAxes(0.7, -0.2, true));

    await act(async () => {
      await result.current.disarm();
    });
    const disarmFrame = result.current.state.lastCommand?.frame;

    act(() => result.current.setAxes(1, 0, true));
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 200));
    });

    expect(disarmFrame).toMatch(/^CMD,1,\d+,0,0\.000,0\.000,0$/);
    expect(result.current.state.lastCommand?.frame).toBe(disarmFrame);
    expect(result.current.state.axes).toEqual({ forward: 0, turn: 0 });
    expect(result.current.state.safetyState).toBe("DISARMED");
    unmount();
  });

  it("sends a WIFI init frame through the active adapter", async () => {
    const { result, unmount } = await connectDemo();

    await act(async () => {
      await result.current.sendWifi("HomeNet", "s3cret!");
    });

    expect(result.current.state.safetyState).toBe("DISARMED");
    expect(result.current.state.events[0]?.message).toContain("WiFi init sent");

    unmount();
  });

  it("does not auto-resume after reconnect", async () => {
    const { result, unmount } = await connectDemo();

    await act(async () => {
      await result.current.arm();
    });
    expect(result.current.state.safetyState).toBe("MANUAL");

    await act(async () => {
      await result.current.disconnect();
    });
    expect(result.current.state.safetyState).toBe("SAFE_STOP");
    expect(result.current.state.axes).toEqual({ forward: 0, turn: 0 });
    expect(result.current.state.links).toEqual({ telemetry: false, command: false });
    expect(result.current.state.selectedRoverId).toBe("test-rover-id");

    const sequenceBeforeReconnect = result.current.state.lastSequence;
    await act(async () => {
      // Reconnecting always targets a selected binding, as the Fleet UI does.
      await result.current.connect("test-rover-id");
    });

    expect(result.current.state.connectionStatus).toBe("connected");
    expect(result.current.state.safetyState).toBe("DISARMED");
    expect(result.current.state.lastSequence).toBe(sequenceBeforeReconnect);

    // Axes changes must not command motion until the operator arms again.
    act(() => {
      result.current.setAxes(1, 1, true);
    });
    expect(result.current.state.lastSequence).toBe(sequenceBeforeReconnect);
    expect(result.current.state.safetyState).toBe("DISARMED");

    unmount();
  });

  it("keeps command sequences unique during rapid joystick updates", async () => {
    const { result, unmount } = await connectDemo();

    await act(async () => {
      await result.current.arm();
    });

    act(() => {
      for (let index = 0; index < 5; index += 1) {
        result.current.setAxes(0.1 * index, 0, true);
      }
      result.current.setAxes(0, 0, false);
    });

    await waitFor(() => {
      // Arm (1) + five drive frames (2-6) + neutral frame (7).
      expect(result.current.state.lastSequence).toBe(7);
    });
    expect(result.current.state.safetyState).toBe("MANUAL");
    expect(result.current.state.events.some((event) => event.message.includes("REJECT_SEQUENCE"))).toBe(
      false,
    );

    unmount();
  });

  it("serializes command writes when a publish takes longer than the drive cadence", async () => {
    const originalWrite = DemoAdapter.prototype.writeCommand;
    let activeWrites = 0;
    let maxActiveWrites = 0;
    const writeSpy = vi
      .spyOn(DemoAdapter.prototype, "writeCommand")
      .mockImplementation(async function (frame: string) {
        activeWrites += 1;
        maxActiveWrites = Math.max(maxActiveWrites, activeWrites);
        try {
          if (frame.startsWith("CMD,") && Number(frame.split(",")[2]) === 2) {
            await new Promise((resolve) => window.setTimeout(resolve, 350));
          }
          await originalWrite.call(this, frame);
        } finally {
          activeWrites -= 1;
        }
      });
    const { result, unmount } = await connectDemo();

    try {
      await act(async () => {
        await result.current.arm();
      });
      act(() => result.current.setAxes(0.5, 0, true));

      await act(async () => {
        await new Promise((resolve) => window.setTimeout(resolve, 650));
      });

      expect(maxActiveWrites).toBe(1);
      expect(result.current.state.safetyState).toBe("MANUAL");
      expect(
        result.current.state.events.some((event) => event.message.includes("REJECT_SEQUENCE")),
      ).toBe(false);
    } finally {
      unmount();
      writeSpy.mockRestore();
    }
  });

  it("refuses a command session when no rover is selected", async () => {
    const { result } = renderHook(() => useRover());
    await act(async () => {
      await result.current.connect();
    });
    expect(result.current.state.connectionStatus).toBe("idle");
    expect(result.current.state.events[0]?.message).toContain("Select a rover");
  });

  it("keeps an armed session alive while the joystick is idle", async () => {
    const { result, unmount } = await connectDemo();
    await act(async () => {
      await result.current.arm();
    });
    const initial = result.current.state.lastSequence;

    await waitFor(() => {
      expect(result.current.state.lastSequence).toBeGreaterThan(initial);
    }, { timeout: 2000 });

    expect(result.current.state.safetyState).toBe("MANUAL");
    expect(result.current.state.events.some((event) => event.message.includes("REJECT_SEQUENCE"))).toBe(false);
    unmount();
  });

  it("disarms a neutral manual session after two minutes", async () => {
    vi.useFakeTimers();
    const { result, unmount } = renderHook(() => useRover());
    try {
      act(() => result.current.toggleDemo());
      await act(async () => {
        await result.current.connect("test-rover-id");
      });
      await act(async () => {
        await result.current.arm();
      });
      expect(result.current.state.safetyState).toBe("MANUAL");

      act(() => result.current.setAxes(0.5, 0, true));
      await act(async () => {
        vi.setSystemTime(Date.now() + 119_850);
        await vi.advanceTimersByTimeAsync(150);
      });
      expect(result.current.state.safetyState).toBe("MANUAL");

      act(() => result.current.setAxes(0, 0, false));
      await act(async () => {
        vi.setSystemTime(Date.now() + 119_850);
        await vi.advanceTimersByTimeAsync(150);
      });

      expect(result.current.state.safetyState).toBe("DISARMED");
      expect(result.current.state.lastCommand?.frame).toMatch(/^CMD,1,\d+,0,0\.000,0\.000,0$/);
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it("selects a rover without connecting and preserves selection across disconnect", async () => {
    const { result, unmount } = await connectDemo("rover-a");
    await act(async () => {
      await result.current.selectRover("rover-b");
    });
    expect(result.current.state.selectedRoverId).toBe("rover-b");
    expect(result.current.state.connectionStatus).toBe("disconnected");
    expect(window.localStorage.getItem("roverx.selectedRoverId")).toBe("rover-b");
    unmount();
  });
});
