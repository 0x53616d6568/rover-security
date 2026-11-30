import assert from "node:assert/strict";
import test from "node:test";

import { parseAck, validateFrame } from "../src/lib/command.mjs";

test("accepts a bounded command frame", () => {
  const parsed = validateFrame("CMD,1,7,1,0.500,-0.250,0");
  assert.deepEqual(parsed, {
    kind: "command",
    sequence: 7,
    arm: true,
    forward: 0.5,
    turn: -0.25,
    stop: false,
  });
});

test("rejects malformed, unbounded, and unknown frames", () => {
  for (const frame of [
    "",
    "CMD,1,7,1,2,0,0",
    "CMD,1,7,1,0,0,2",
    "CMD,1,4294967296,1,0,0,0",
    "CMD,1,x,1,0,0,0",
    "CMD,2,7,1,0,0,0",
    "BOGUS,1,7,1,0,0,0",
    "WIFI,,",
    "A".repeat(65),
  ]) {
    assert.throws(() => validateFrame(frame), frame);
  }
});

test("accepts a WiFi provisioning frame", () => {
  assert.deepEqual(validateFrame("WIFI,my-ssid,secret"), {
    kind: "wifi",
    ssid: "my-ssid",
  });
});

test("rejects WiFi frames with an extra comma", () => {
  assert.throws(() => validateFrame("WIFI,my,ssid,secret"), /no commas/);
});

test("extracts ACKs but ignores heartbeats", () => {
  assert.deepEqual(parseAck("STATE=MANUAL;EVENT=ACCEPTED;SEQ=12;VALID=1"), {
    sequence: 12,
    event: "ACCEPTED",
  });
  assert.equal(parseAck("STATE=MANUAL;EVENT=HEARTBEAT;SEQ=12"), null);
  assert.equal(parseAck("STATE=MANUAL;SEQ=12"), null);
});
