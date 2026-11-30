import { config } from "../config.mjs";

/** Public STUN is enough for most networks; TURN is opt-in via env. */
const DEFAULT_STUN = ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"];

export function cameraIceServers() {
  const servers = [{ urls: [...DEFAULT_STUN] }];
  const { turnUrl, turnUser, turnPass } = config.camera;
  if (turnUrl) {
    servers.push({
      urls: turnUrl,
      username: turnUser,
      credential: turnPass,
    });
  }
  return servers;
}
