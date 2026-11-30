import assert from "node:assert/strict";
import test from "node:test";

import { parseCameraSource } from "../src/lib/camera.mjs";
import { ApiError } from "../src/lib/http.mjs";

test("accepts a private LAN MJPEG source", () => {
  assert.equal(parseCameraSource("http://192.168.1.42:8080/video").href, "http://192.168.1.42:8080/video");
  assert.equal(parseCameraSource("http://10.0.7.15:8080/video").hostname, "10.0.7.15");
});

test("accepts loopback for local development", () => {
  assert.equal(parseCameraSource("http://127.0.0.1:8080/video").hostname, "127.0.0.1");
});

test("accepts IPv6 loopback", () => {
  assert.equal(parseCameraSource("http://[::1]:8080/video").hostname, "[::1]");
});

test("rejects public addresses before a proxy fetch can be attempted", () => {
  for (const source of [
    "http://8.8.8.8/video",
    "http://camera.example.com/video",
    "http://169.254.169.254/latest/meta-data",
  ]) {
    assert.throws(() => parseCameraSource(source), ApiError);
  }
});

test("rejects sources that are not absolute http(s) URLs", () => {
  for (const source of [
    "",
    "192.168.1.42:8080/video",
    "ftp://192.168.1.42:8080/video",
    "http://",
  ]) {
    assert.throws(() => parseCameraSource(source), ApiError);
  }
});
