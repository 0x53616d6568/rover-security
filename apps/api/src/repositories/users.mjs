import { pool } from "../db/pool.mjs";

export async function findUserById(id) {
  const { rows } = await pool.query("SELECT * FROM users WHERE id = $1", [id]);
  return rows[0] ?? null;
}

export async function findUserByName(name) {
  const { rows } = await pool.query(
    "SELECT * FROM users WHERE lower(name) = lower($1) LIMIT 1",
    [name],
  );
  return rows[0] ?? null;
}

export async function listUsers() {
  const { rows } = await pool.query("SELECT * FROM users ORDER BY created_at ASC");
  return rows;
}

export async function listUsersByManager(managerId) {
  const { rows } = await pool.query(
    "SELECT * FROM users WHERE created_by = $1 ORDER BY created_at ASC",
    [managerId],
  );
  return rows;
}

export async function createUser({ id, name, passwordHash, role = "user", createdBy = null }) {
  const { rows } = await pool.query(
    `INSERT INTO users(id, name, password_hash, role, created_by, created_at)
     VALUES($1, $2, $3, $4, $5, now()) RETURNING *`,
    [id, name, passwordHash, role, createdBy],
  );
  return rows[0];
}

export async function updateUser(id, { name, passwordHash, role }) {
  const { rows } = await pool.query(
    `UPDATE users
        SET name = COALESCE($2, name),
            password_hash = COALESCE($3, password_hash),
            role = COALESCE($4, role)
      WHERE id = $1
      RETURNING *`,
    [id, name ?? null, passwordHash ?? null, role ?? null],
  );
  return rows[0] ?? null;
}

export async function deleteUser(id) {
  await pool.query("DELETE FROM users WHERE id = $1", [id]);
}

export async function setActiveRover(userId, roverId) {
  await pool.query("UPDATE users SET active_rover_id = $1 WHERE id = $2", [roverId, userId]);
}
