import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import type { Plugin, ViteDevServer } from "vite";
import basicSsl from "@vitejs/plugin-basic-ssl";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * `public/cockpit.html` is copied as-is and is not part of Vite's module graph.
 * Editing it makes Vite send a full reload aimed at `/public/cockpit.html`,
 * which the open page ignores. Broadcast a custom event instead so the
 * dashboard can reload only the 3D iframe without dropping the MQTT session.
 */
function reloadCockpitHud(): Plugin {
  let hudFile = "";
  return {
    name: "reload-cockpit-hud",
    configResolved(config) {
      hudFile = path.resolve(config.publicDir, "cockpit.html");
    },
    configureServer(server: ViteDevServer) {
      const notify = (file: string) => {
        if (path.resolve(file) !== hudFile) return;
        server.hot.send("cockpit-hud-update");
        server.config.logger.info("cockpit HUD changed — reloading iframe", {
          timestamp: true,
        });
      };
      server.watcher.on("change", notify);
      server.watcher.on("add", notify);
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), basicSsl(), reloadCockpitHud()],
  server: {
    host: true,
    proxy: {
      "/api": {
        target: process.env.VITE_API_PROXY_TARGET ?? "http://127.0.0.1:8080",
        changeOrigin: true,
      },
    },
  },
  build: {
    rollupOptions: {
      // The dashboard and the phone camera transmitter are separate documents:
      // `/publish` is served by Vercel as this extra entry, never as the console.
      input: {
        main: path.resolve(rootDir, "index.html"),
        publish: path.resolve(rootDir, "publish.html"),
      },
    },
  },
});
