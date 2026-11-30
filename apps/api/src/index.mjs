let createApp;
let config;
let closeDatabase;
let markDatabaseReady;
let migrate;
let mqtt;

try {
  [{ createApp }, { config }, { closeDatabase, markDatabaseReady }, { migrate }, mqtt] = await Promise.all([
    import("./app.mjs"),
    import("./config.mjs"),
    import("./db/pool.mjs"),
    import("./db/migrate.mjs"),
    import("./services/mqtt.mjs"),
  ]);
} catch (error) {
  // Fail loudly and last: Render shows the tail of the log, so a bad env var
  // must be the final line rather than a stack trace buried above the npm noise.
  console.error("[rover-api] fatal startup error:", error instanceof Error ? error.message : error);
  process.exit(1);
}

const app = createApp();
let retryTimer;

async function ensureSchema() {
  try {
    await migrate();
    console.log("[rover-api] database schema ready");
    return true;
  } catch (error) {
    markDatabaseReady(false);
    console.error(
      "[rover-api] PostgreSQL unavailable; API will answer 503 until it reconnects:",
      error.message,
    );
    return false;
  }
}

async function boot() {
  // MQTT connections are long-lived and fail-soft: the API still boots if a
  // broker is down, and mqtt.js reconnects in the background.
  mqtt.start();

  const ready = await ensureSchema();
  if (!ready) {
    // Keep trying so a database started after the API still gets its schema.
    retryTimer = setInterval(() => {
      void ensureSchema().then((ok) => {
        if (ok && retryTimer) clearInterval(retryTimer);
      });
    }, 15_000);
    retryTimer.unref();
  }

  const server = app.listen(config.port, config.host, () => {
    console.log(`[rover-api] listening on http://${config.host}:${config.port}`);
    console.log(`[rover-api] environment: ${config.env}`);
  });

  server.on("error", (error) => {
    console.error(`[rover-api] server error on ${config.host}:${config.port}:`, error.message);
    process.exit(1);
  });

  const shutdown = async (signal) => {
    console.log(`[rover-api] ${signal}; shutting down`);
    if (retryTimer) clearInterval(retryTimer);
    server.close(() => undefined);
    mqtt.close();
    await closeDatabase();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

void boot().catch((error) => {
  console.error("[rover-api] fatal boot error:", error instanceof Error ? error.message : error);
  process.exit(1);
});
