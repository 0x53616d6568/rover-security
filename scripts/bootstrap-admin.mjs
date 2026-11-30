#!/usr/bin/env node
// Create the first superadmin explicitly. Never expose this as a public route.
// Usage: node --env-file=.env.local scripts/bootstrap-admin.mjs
import crypto from "node:crypto";
import pg from "pg";

import { hashPassword } from "../apps/api/src/lib/crypto.mjs";

const name = process.env.BOOTSTRAP_ADMIN_NAME?.trim();
const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;

if (!name || !password) {
  console.error("Set BOOTSTRAP_ADMIN_NAME and BOOTSTRAP_ADMIN_PASSWORD before running.");
  process.exit(1);
}
if (password.length < 8) {
  console.error("BOOTSTRAP_ADMIN_PASSWORD must be at least 8 characters.");
  process.exit(1);
}

const connectionString =
  process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL (or DATABASE_URL_UNPOOLED) is not set.");
  process.exit(1);
}

const pool = new pg.Pool({
  connectionString,
  ssl: /[?&]sslmode=(?:require|verify-ca|verify-full)\b/i.test(connectionString)
    ? { rejectUnauthorized: true }
    : undefined,
  max: 1,
});

try {
  const existing = await pool.query("SELECT id, role FROM users WHERE lower(name) = lower($1)", [name]);
  if (existing.rows.length > 0) {
    console.error("An account with that name already exists. Choose a different bootstrap name.");
    process.exit(1);
  }

  const id = `user_${crypto.randomBytes(8).toString("hex")}`;
  await pool.query(
    `INSERT INTO users(id, name, password_hash, role, created_by, created_at)
     VALUES($1, $2, $3, 'superadmin', NULL, now())`,
    [id, name, hashPassword(password)],
  );
  console.log(`Created superadmin '${name}' (${id}).`);
  console.log("Store the password in your secret manager, then unset BOOTSTRAP_ADMIN_*.");
} catch (error) {
  console.error("Bootstrap failed:", error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
