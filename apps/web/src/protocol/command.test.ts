import { describe, expect, it } from "vitest";

import { clampAxis, encodeCommand, encodeWifi, isSafetyState } from "./command";

describe("clampAxis", () => {
  it("clamps values into the firmware-accepted range", () => {
    expect(clampAxis(0.4)).toBe(0.4);
    expect(clampAxis(2)).toBe(1);
    expect(clampAxis(-2)).toBe(-1);
  });

  it("maps non-finite values to neutral", () => {
    expect(clampAxis(Number.NaN)).toBe(0);
    expect(clampAxis(Number.POSITIVE_INFINITY)).toBe(0);
    expect(clampAxis(Number.NEGATIVE_INFINITY)).toBe(0);
  });
});

describe("encodeCommand", () => {
  it("emits the exact firmware frame layout", () => {
    expect(
      encodeCommand({
        sequence: 7,
        arm: true,
        forward: 0.5,
        turn: -0.25,
        stop: false,
      }),
    ).toBe("CMD,1,7,1,0.500,-0.250,0");
  });

  it("defaults to protocol version 1 and supports version overrides", () => {
    expect(
      encodeCommand({ sequence: 1, arm: false, forward: 0, turn: 0, stop: true }),
    ).toBe("CMD,1,1,0,0.000,0.000,1");
    expect(
      encodeCommand({
        version: 2,
        sequence: 1,
        arm: false,
        forward: 0,
        turn: 0,
        stop: true,
      }),
    ).toBe("CMD,2,1,0,0.000,0.000,1");
  });

  it("clamps axes before writing so malformed values never reach the rover", () => {
    expect(
      encodeCommand({
        sequence: 3,
        arm: true,
        forward: 9,
        turn: -9,
        stop: false,
      }),
    ).toBe("CMD,1,3,1,1.000,-1.000,0");
  });

  it("truncates fractional sequence numbers", () => {
    expect(
      encodeCommand({ sequence: 12.9, arm: false, forward: 0, turn: 0, stop: true }),
    ).toBe("CMD,1,12,0,0.000,0.000,1");
  });
});

describe("encodeWifi", () => {
  it("emits the firmware WIFI frame layout", () => {
    expect(encodeWifi("HomeNet", "s3cret!")).toBe("WIFI,HomeNet,s3cret!");
  });

  it("trims surrounding whitespace from ssid and password", () => {
    expect(encodeWifi("  HomeNet  ", "  s3cret!  ")).toBe("WIFI,HomeNet,s3cret!");
  });

  it("rejects empty ssid or password", () => {
    expect(() => encodeWifi("   ", "s3cret!")).toThrow("non-empty");
    expect(() => encodeWifi("HomeNet", "  ")).toThrow("non-empty");
  });

  it("rejects commas so dashboard, API and firmware parse the same frame", () => {
    expect(() => encodeWifi("Home,Net", "s3cret!")).toThrow("comma");
    expect(() => encodeWifi("HomeNet", "s3,cret!")).toThrow("comma");
  });

  it("rejects frames that exceed the firmware BLE frame limit", () => {
    expect(() => encodeWifi("A".repeat(40), "B".repeat(40))).toThrow("64-byte");
  });
});

describe("isSafetyState", () => {
  it("accepts only firmware safety states", () => {
    for (const state of ["BOOT_SAFE", "DISARMED", "MANUAL", "SAFE_STOP", "FAULT"]) {
      expect(isSafetyState(state)).toBe(true);
    }
    expect(isSafetyState("manual")).toBe(false);
    expect(isSafetyState("UNKNOWN")).toBe(false);
    expect(isSafetyState("")).toBe(false);
  });
});
