import crypto from "node:crypto";
import { Router } from "express";

import { hashPassword, normalizeMac, roverIdForMac } from "../lib/crypto.mjs";
import { ApiError, asyncHandler, readPassword, readText, send } from "../lib/http.mjs";
import { requireAuth } from "../middleware/auth.mjs";
import {
  canAssignRover,
  canChangeRole,
  canManageUser,
  canViewUser,
  isManager,
  roleForNewUser,
} from "../services/authorization.mjs";
import { encryptMac, roverView, userView } from "../services/serializers.mjs";
import {
  createUser,
  deleteUser,
  findUserById,
  listUsers,
  updateUser,
} from "../repositories/users.mjs";
import {
  deleteRover,
  findRover,
  listRoversForUser,
  upsertRover,
} from "../repositories/rovers.mjs";

export const usersRouter = Router();

usersRouter.use(requireAuth);

function forbidden(message = "You do not have permission to do that.") {
  throw new ApiError(403, message, "forbidden");
}

async function loadTarget(req) {
  const target = await findUserById(req.params.id);
  if (!target) throw new ApiError(404, "Account not found.", "user_not_found");
  return target;
}

/** List only accounts this actor is allowed to see. */
usersRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const rows = await listUsers();
    const users = rows.filter((row) => canViewUser(req.user, row)).map(userView);
    send(res, 200, { ok: true, users });
  }),
);

/** superadmin -> admin, admin -> user. Users may not create accounts. */
usersRouter.post(
  "/",
  asyncHandler(async (req, res) => {
    if (!isManager(req.user)) forbidden("Only managers can create accounts.");

    let role;
    try {
      role = roleForNewUser(req.user, req.body?.role);
    } catch (error) {
      throw new ApiError(400, error.message, "invalid_role");
    }

    const name = readText(req.body?.name, { field: "Account name", min: 2, max: 40 });
    const password = readPassword(req.body?.password);

    const user = await createUser({
      id: `user_${crypto.randomBytes(8).toString("hex")}`,
      name,
      passwordHash: hashPassword(password),
      role,
      createdBy: req.user.id,
    });

    send(res, 201, { ok: true, user: userView(user) });
  }),
);

usersRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const target = await loadTarget(req);
    if (!canViewUser(req.user, target)) forbidden();
    send(res, 200, {
      ok: true,
      user: userView(target),
      canManage: canManageUser(req.user, target),
    });
  }),
);

/** Name/password for self or managed accounts; role changes are superadmin-only. */
usersRouter.patch(
  "/:id",
  asyncHandler(async (req, res) => {
    const target = await loadTarget(req);
    if (!canManageUser(req.user, target)) forbidden();

    const patch = {};
    if (req.body?.name !== undefined) {
      patch.name = readText(req.body.name, { field: "Account name", min: 2, max: 40 });
    }
    if (req.body?.password !== undefined && req.body.password !== "") {
      patch.passwordHash = hashPassword(readPassword(req.body.password));
    }
    if (req.body?.role !== undefined) {
      if (!canChangeRole(req.user, target, req.body.role)) {
        forbidden("You cannot change that account's role.");
      }
      patch.role = req.body.role;
    }
    if (Object.keys(patch).length === 0) {
      throw new ApiError(400, "No updatable fields were provided.", "validation_error");
    }

    const updated = await updateUser(target.id, patch);
    send(res, 200, { ok: true, user: userView(updated) });
  }),
);

usersRouter.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const target = await loadTarget(req);
    if (target.id === req.user.id) {
      throw new ApiError(400, "You cannot delete your own account.", "self_delete");
    }
    if (!canManageUser(req.user, target)) forbidden();
    await deleteUser(target.id);
    send(res, 200, { ok: true });
  }),
);

usersRouter.get(
  "/:id/rovers",
  asyncHandler(async (req, res) => {
    const target = await loadTarget(req);
    if (!canViewUser(req.user, target)) forbidden();

    const rows = await listRoversForUser(target.id);
    send(res, 200, {
      ok: true,
      user: userView(target),
      rovers: rows.map(roverView),
      canManage: canAssignRover(req.user, target),
    });
  }),
);

usersRouter.post(
  "/:id/rovers",
  asyncHandler(async (req, res) => {
    const target = await loadTarget(req);
    if (!canAssignRover(req.user, target)) {
      forbidden("You can only bind rovers to accounts you manage.");
    }

    const normalized = normalizeMac(req.body?.mac);
    if (!normalized) {
      throw new ApiError(400, "Enter a valid MAC address (AA:BB:CC:DD:EE:FF).", "invalid_mac");
    }

    const roverId = roverIdForMac(normalized);
    const existing = await findRover(roverId);
    if (existing && existing.user_id !== target.id) {
      throw new ApiError(409, "That rover is already bound to another account.", "rover_claimed");
    }

    const row = await upsertRover({
      roverId,
      userId: target.id,
      macCipher: encryptMac(normalized),
    });

    send(res, 201, { ok: true, rover: roverView(row) });
  }),
);

usersRouter.delete(
  "/:id/rovers/:roverId",
  asyncHandler(async (req, res) => {
    const target = await loadTarget(req);
    if (!canAssignRover(req.user, target)) forbidden();

    const binding = await findRover(req.params.roverId);
    if (!binding || binding.user_id !== target.id) {
      throw new ApiError(404, "Rover not found for this account.", "rover_not_found");
    }

    await deleteRover(binding.rover_id);
    send(res, 200, { ok: true });
  }),
);
