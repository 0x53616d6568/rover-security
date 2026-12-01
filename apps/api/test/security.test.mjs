import assert from "node:assert/strict";
import test from "node:test";

import { securityHeaders } from "../src/middleware/security.mjs";

function run(req = { headers: {}, method: "GET" }) {
  const headers = {};
  const res = {
    setHeader(key, value) {
      headers[key.toLowerCase()] = value;
    },
    sendStatus() {},
  };
  let nextCalled = false;
  securityHeaders(req, res, () => {
    nextCalled = true;
  });
  return { headers, nextCalled };
}

test("sets baseline security headers on API responses", () => {
  const { headers, nextCalled } = run();

  assert.equal(headers["x-content-type-options"], "nosniff");
  assert.equal(headers["x-frame-options"], "DENY");
  assert.equal(headers["referrer-policy"], "no-referrer");
  assert.match(headers["permissions-policy"], /camera=\(\)/);
  assert.match(headers["content-security-policy"], /default-src 'none'/);
  assert.match(headers["content-security-policy"], /frame-ancestors 'none'/);
  assert.equal(nextCalled, true);
});
