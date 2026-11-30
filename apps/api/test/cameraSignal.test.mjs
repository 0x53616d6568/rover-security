import assert from "node:assert/strict";
import test from "node:test";

import { ApiError } from "../src/lib/http.mjs";
import { readSignalMessage } from "../src/lib/cameraSignal.mjs";

function rejects(value, code) {
  assert.throws(
    () => readSignalMessage(value),
    (error) => error instanceof ApiError && (code === undefined || error.code === code),
  );
}

test("accepts the payload-free signal types", () => {
  assert.deepEqual(readSignalMessage({ type: "hello" }), { type: "hello" });
  assert.deepEqual(readSignalMessage({ type: "bye" }), { type: "bye" });
});

test("accepts and normalizes an offer or answer with an SDP body", () => {
  assert.deepEqual(readSignalMessage({ type: "offer", sdp: "v=0\r\n" }), { type: "offer", sdp: "v=0\r\n" });
  assert.deepEqual(readSignalMessage({ type: "answer", sdp: "v=0\r\n" }), { type: "answer", sdp: "v=0\r\n" });
});

test("drops unknown fields instead of relaying them", () => {
  const result = readSignalMessage({ type: "hello", injected: "payload", nested: { a: 1 } });
  assert.deepEqual(result, { type: "hello" });
});

test("rejects offers and answers without a usable SDP", () => {
  rejects({ type: "offer" });
  rejects({ type: "offer", sdp: "" });
  rejects({ type: "offer", sdp: 42 });
  rejects({ type: "answer", sdp: "x".repeat(20_001) });
});

test("accepts the end-of-candidates marker and a real candidate", () => {
  assert.deepEqual(readSignalMessage({ type: "ice", candidate: null }), { type: "ice", candidate: null });

  const candidate = {
    candidate: "candidate:1 1 UDP 2122260223 192.168.1.5 50000 typ host",
    sdpMid: "0",
    sdpMLineIndex: 0,
    usernameFragment: "abcd",
    extra: "dropped",
  };
  assert.deepEqual(readSignalMessage({ type: "ice", candidate }), {
    type: "ice",
    candidate: {
      candidate: candidate.candidate,
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: "abcd",
    },
  });
});

test("rejects malformed ICE candidates", () => {
  rejects({ type: "ice" });
  rejects({ type: "ice", candidate: "not-an-object" });
  rejects({ type: "ice", candidate: { candidate: 7 } });
  rejects({ type: "ice", candidate: { candidate: "x".repeat(2_049) } });
});

test("rejects unknown types and non-object payloads", () => {
  rejects({ type: "restart" });
  rejects({ type: "" });
  rejects(null);
  rejects("hello");
  rejects(["hello"]);
});

test("rejects a message that is too large overall", () => {
  rejects({ type: "hello", blob: "x".repeat(25_000) }, "validation_error");
});
