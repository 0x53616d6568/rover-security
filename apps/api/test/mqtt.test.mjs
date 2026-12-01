import assert from "node:assert/strict";
import test from "node:test";

import { parseAck } from "../src/lib/command.mjs";
import { commandAckTimeoutFrame } from "../src/services/mqtt.mjs";

test("ACK timeout telemetry preserves current readings and state without posing as a rover ACK", () => {
  const frame = commandAckTimeoutFrame(
    "MANUAL",
    42,
    "STATE=MANUAL;EVENT=ACCEPTED;SEQ=41;VALID=1;SENSOR_DATA=available;AGE_MS=20;GPS=1,2",
  );

  assert.match(frame, /STATE=MANUAL/);
  assert.match(frame, /EVENT=COMMAND_ACK_TIMEOUT/);
  assert.match(frame, /ACK_SEQ=42/);
  assert.match(frame, /SENSOR_DATA=available/);
  assert.match(frame, /GPS=1,2/);
  assert.doesNotMatch(frame, /STATE=SAFE_STOP|;SEQ=/);
  assert.equal(parseAck(frame), null);
});
