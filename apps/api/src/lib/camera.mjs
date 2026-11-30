import net from "node:net";

import { ApiError } from "./http.mjs";

const MIN_SOURCE_LENGTH = 8;
const MAX_SOURCE_LENGTH = 256;

function parseIPv4(address) {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => Number.parseInt(part, 10));
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return null;
  return ((octets[0] * 256 + octets[1]) * 256 + octets[2]) * 256 + octets[3];
}

function isPrivateRange(address, family) {
  if (family === 6) {
    // fc00::/7 (ULA) or loopback ::1; link-local (fe80::/10) is excluded.
    if (address === "::1") return true;
    const firstHextet = Number.parseInt(address.split(":")[0], 16);
    return (firstHextet & 0xfe00) === 0xfc00;
  }

  const ip = parseIPv4(address);
  if (ip === null) return false;
  const ranges = [
    [parseIPv4("10.0.0.0"), 8],
    [parseIPv4("172.16.0.0"), 12],
    [parseIPv4("192.168.0.0"), 16],
    [parseIPv4("100.64.0.0"), 10],
    [parseIPv4("127.0.0.0"), 8],
  ];
  for (const [base, prefix] of ranges) {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    if ((ip & mask) === (base & mask)) return true;
  }
  return false;
}

export function isPrivateCameraAddress(hostname) {
  const address = String(hostname ?? "").replace(/^\[|\]$/g, "");
  const family = net.isIP(address);
  if (family === 0) return false;
  // Loopback + RFC1918/CGNAT ranges only; link-local (cloud metadata) is excluded.
  return isPrivateRange(address, family);
}

/** Validate an external camera MJPEG stream URL before it is ever used as a proxy target. */
export function parseCameraSource(raw) {
  const value = String(raw ?? "").trim();
  if (value.length < MIN_SOURCE_LENGTH || value.length > MAX_SOURCE_LENGTH) {
    throw new ApiError(
      400,
      `Camera source must be a LAN MJPEG URL of ${MIN_SOURCE_LENGTH} to ${MAX_SOURCE_LENGTH} characters.`,
      "validation_error",
    );
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ApiError(400, "Camera source must be a valid absolute http(s) URL.", "validation_error");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ApiError(400, "Camera source must use http or https.", "validation_error");
  }

  if (!isPrivateCameraAddress(url.hostname)) {
    throw new ApiError(400, "Camera source must point at a private LAN address.", "validation_error");
  }

  return url;
}
