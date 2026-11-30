import pg from "pg";

import { config } from "../config.mjs";

const { Pool } = pg;

const ssl = config.databaseSsl ? { rejectUnauthorized: true } : undefined;

/** Pooled connection for normal application queries (Neon -pooler endpoint). */
export const pool = new Pool({
  connectionString: config.databaseUrl,
  ssl,
  max: 5,
  connectionTimeoutMillis: 3000,
  idleTimeoutMillis: 30_000,
});

/** Direct connection for migrations/DDL (session state is not pooled away). */
export const migrationPool = new Pool({
  connectionString: config.migrationDatabaseUrl,
  ssl,
  max: 1,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 10_000,
});

let databaseReady = false;

pool.on("error", (error) => {
  databaseReady = false;
  console.error("[rover-api] idle database client error:", error.message);
});

export function isDatabaseReady() {
  return databaseReady;
}

export function markDatabaseReady(ready) {
  databaseReady = ready;
}

export async function pingDatabase() {
  await pool.query("SELECT 1");
  databaseReady = true;
  return true;
}

export async function closeDatabase() {
  await Promise.allSettled([pool.end(), migrationPool.end()]);
}
