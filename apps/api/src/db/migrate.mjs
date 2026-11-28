import { markDatabaseReady, migrationPool } from "./pool.mjs";

const MIGRATIONS = [
  `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    active_rover_id TEXT,
    password_hash TEXT,
    role TEXT NOT NULL DEFAULT 'user',
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )
  `,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS active_rover_id TEXT`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user'`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS created_by TEXT REFERENCES users(id) ON DELETE SET NULL`,
  `DO $$
   BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_role_check') THEN
       ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('superadmin', 'admin', 'user'));
     END IF;
   END $$`,
  `CREATE INDEX IF NOT EXISTS users_created_by_idx ON users (created_by)`,
  `
  CREATE TABLE IF NOT EXISTS rover_bindings (
    rover_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mac_cipher TEXT NOT NULL,
    connection_count INTEGER NOT NULL DEFAULT 0 CHECK (connection_count >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )
  `,
  `CREATE INDEX IF NOT EXISTS rover_bindings_user_idx ON rover_bindings (user_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS users_name_lower_idx ON users (lower(name))`,
];

/** Apply the schema in order. Safe to run on every boot. */
export async function migrate() {
  for (const statement of MIGRATIONS) {
    await migrationPool.query(statement);
  }
  markDatabaseReady(true);
}
