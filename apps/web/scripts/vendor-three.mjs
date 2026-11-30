/**
 * Copies the pinned Three.js build and the addons the cockpit HUD imports into
 * `public/vendor/three`, so `/cockpit.html` never depends on a CDN.
 *
 * The HUD must render on a rover LAN with no internet access, and a blocked
 * CDN used to leave the 3D stage black with no explanation.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "..");
const dest = path.join(webRoot, "public", "vendor", "three");

/** Resolve the installed package root without relying on package.json exports. */
function threeRoot() {
  const entry = fileURLToPath(import.meta.resolve("three"));
  return path.resolve(path.dirname(entry), "..");
}

const files = [
  ["build/three.module.js", "three.module.js"],
  ["examples/jsm/loaders/GLTFLoader.js", "loaders/GLTFLoader.js"],
  ["examples/jsm/controls/OrbitControls.js", "controls/OrbitControls.js"],
  ["examples/jsm/environments/RoomEnvironment.js", "environments/RoomEnvironment.js"],
  ["examples/jsm/utils/BufferGeometryUtils.js", "utils/BufferGeometryUtils.js"],
];

function main() {
  const root = threeRoot();
  const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
  const stamp = path.join(dest, "VERSION");

  if (fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8").trim() === version) {
    return;
  }

  fs.rmSync(dest, { recursive: true, force: true });
  for (const [from, to] of files) {
    const target = path.join(dest, to);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, from), target);
  }
  fs.writeFileSync(stamp, `${version}\n`);
  console.log(`vendored three@${version} -> public/vendor/three`);
}

main();
