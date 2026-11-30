import assert from "node:assert/strict";
import test from "node:test";

import { ApiError } from "../src/lib/http.mjs";
import {
  assertCameraSessionOwner,
  cameraSessionView,
  claimCameraSession,
  createCameraSession,
  endCameraSession,
  getCameraSession,
  resetCameraSessionsForTests,
  verifyPublisherToken,
} from "../src/lib/cameraSession.mjs";

const OWNER = { id: "user-1", role: "user" };
const OTHER = { id: "user-2", role: "user" };
const SUPERADMIN = { id: "root", role: "superadmin" };

test.beforeEach(() => {
  resetCameraSessionsForTests();
});

test("creates an unclaimed session with a six-digit code", () => {
  const session = createCameraSession({ userId: OWNER.id, roverId: "rover-1" });

  assert.match(session.code, /^\d{6}$/);
  assert.equal(session.userId, OWNER.id);
  assert.equal(session.roverId, "rover-1");
  assert.equal(session.claimedAt, null);
  assert.equal(session.publisherToken, null);
  assert.ok(session.expiresAt > Date.now());
  assert.equal(getCameraSession(session.id)?.id, session.id);
});

test("never exposes the publisher token in the operator view", () => {
  const session = createCameraSession({ userId: OWNER.id });
  claimCameraSession(session.code);

  const view = cameraSessionView(session);
  assert.equal(view.claimed, true);
  assert.equal(view.code, session.code);
  assert.equal("publisherToken" in view, false);
});

test("rejects a code that is not six digits", () => {
  for (const code of ["", "12345", "1234567", "abcdef", null, undefined]) {
    assert.throws(() => claimCameraSession(code), ApiError);
  }
});

test("claims a code once and refuses reuse", () => {
  const session = createCameraSession({ userId: OWNER.id });

  const claimed = claimCameraSession(session.code);
  assert.equal(claimed.id, session.id);
  assert.ok(claimed.publisherToken.length >= 32);

  assert.throws(
    () => claimCameraSession(session.code),
    (error) => error instanceof ApiError && error.code === "camera_code_used",
  );
});

test("rejects an unknown pairing code", () => {
  createCameraSession({ userId: OWNER.id });
  assert.throws(
    () => claimCameraSession("000000"),
    (error) => error instanceof ApiError && error.code === "camera_code_invalid",
  );
});

test("verifies the publisher token in constant time and rejects others", () => {
  const session = createCameraSession({ userId: OWNER.id });
  claimCameraSession(session.code);

  assert.equal(verifyPublisherToken(session, session.publisherToken), true);
  assert.equal(verifyPublisherToken(session, "not-the-token"), false);
  assert.equal(verifyPublisherToken(session, ""), false);
  assert.equal(verifyPublisherToken({ publisherToken: null }, session.publisherToken), false);
});

test("limits how many sessions one operator can open", () => {
  for (let index = 0; index < 4; index += 1) createCameraSession({ userId: OWNER.id });
  assert.throws(
    () => createCameraSession({ userId: OWNER.id }),
    (error) => error instanceof ApiError && error.status === 429,
  );
});

test("only the owner or a superadmin may use a session", () => {
  const session = createCameraSession({ userId: OWNER.id });

  assert.doesNotThrow(() => assertCameraSessionOwner(session, OWNER));
  assert.doesNotThrow(() => assertCameraSessionOwner(session, SUPERADMIN));
  assert.throws(
    () => assertCameraSessionOwner(session, OTHER),
    (error) => error instanceof ApiError && error.status === 403,
  );
  assert.throws(
    () => assertCameraSessionOwner(null, OWNER),
    (error) => error instanceof ApiError && error.status === 404,
  );
});

test("ending a session removes it from the store", () => {
  const session = createCameraSession({ userId: OWNER.id });
  assert.equal(endCameraSession(session.id), true);
  assert.equal(getCameraSession(session.id), null);
});
