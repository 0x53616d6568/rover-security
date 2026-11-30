import assert from "node:assert/strict";
import test from "node:test";

import { ApiError } from "../src/lib/http.mjs";
import {
  attachSignalClient,
  broadcastSignal,
  closeSignals,
  resetSignalsForTests,
  signalPresence,
} from "../src/lib/signalHub.mjs";

function fakeResponse() {
  const written = [];
  return {
    written,
    res: {
      write: (chunk) => {
        written.push(String(chunk));
      },
      end: () => {
        written.push("__end__");
      },
    },
  };
}

function signalsOf(fake) {
  return fake.written
    .filter((chunk) => chunk.startsWith("event: signal"))
    .map((chunk) => JSON.parse(chunk.slice(chunk.indexOf("data: ") + 6)));
}

test.beforeEach(() => {
  resetSignalsForTests();
});

test("tracks viewer and publisher presence in a room", () => {
  const viewer = fakeResponse();
  const publisher = fakeResponse();

  attachSignalClient("room-1", "viewer", viewer.res);
  attachSignalClient("room-1", "publisher", publisher.res);

  assert.deepEqual(signalPresence("room-1"), { viewer: true, publisher: true });
  assert.deepEqual(signalPresence("room-2"), { viewer: false, publisher: false });
});

test("relays viewer signals to the publisher only", () => {
  const viewer = fakeResponse();
  const publisher = fakeResponse();
  attachSignalClient("room-1", "viewer", viewer.res);
  attachSignalClient("room-1", "publisher", publisher.res);

  const delivered = broadcastSignal("room-1", "viewer", { type: "hello" });

  assert.equal(delivered, 1);
  assert.deepEqual(signalsOf(publisher), [{ type: "hello" }]);
  assert.deepEqual(signalsOf(viewer), []);
});

test("relays publisher signals to the viewer only", () => {
  const viewer = fakeResponse();
  const publisher = fakeResponse();
  attachSignalClient("room-1", "viewer", viewer.res);
  attachSignalClient("room-1", "publisher", publisher.res);

  broadcastSignal("room-1", "publisher", { type: "offer", sdp: "v=0" });

  assert.deepEqual(signalsOf(viewer), [{ type: "offer", sdp: "v=0" }]);
  assert.deepEqual(signalsOf(publisher), []);
});

test("drops a signal when nobody is listening on the other side", () => {
  const viewer = fakeResponse();
  attachSignalClient("room-1", "viewer", viewer.res);

  assert.equal(broadcastSignal("room-1", "viewer", { type: "hello" }), 0);
  assert.equal(broadcastSignal("room-404", "viewer", { type: "hello" }), 0);
});

test("detaching a client removes its presence", () => {
  const viewer = fakeResponse();
  const publisher = fakeResponse();
  const detachViewer = attachSignalClient("room-1", "viewer", viewer.res);
  attachSignalClient("room-1", "publisher", publisher.res);

  detachViewer();

  assert.deepEqual(signalPresence("room-1"), { viewer: false, publisher: true });
});

test("caps clients per role", () => {
  const first = fakeResponse();
  const second = fakeResponse();
  const third = fakeResponse();

  attachSignalClient("room-1", "viewer", first.res);
  attachSignalClient("room-1", "viewer", second.res);

  assert.throws(
    () => attachSignalClient("room-1", "viewer", third.res),
    (error) => error instanceof ApiError && error.status === 429,
  );
});

test("closing a room ends every stream and clears presence", () => {
  const viewer = fakeResponse();
  const publisher = fakeResponse();
  attachSignalClient("room-1", "viewer", viewer.res);
  attachSignalClient("room-1", "publisher", publisher.res);

  closeSignals("room-1");

  assert.ok(viewer.written.includes("__end__"));
  assert.ok(publisher.written.includes("__end__"));
  assert.deepEqual(signalPresence("room-1"), { viewer: false, publisher: false });
});
