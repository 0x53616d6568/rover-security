import assert from "node:assert/strict";
import test from "node:test";

import {
  canAssignRover,
  canChangeRole,
  canDriveRover,
  canManageUser,
  canViewUser,
  roleForNewUser,
} from "../src/services/authorization.mjs";

const superadmin = { id: "s1", role: "superadmin" };
const admin = { id: "a1", role: "admin" };
const otherAdmin = { id: "a2", role: "admin", created_by: "s1" };
const user = { id: "u1", role: "user", created_by: "a1" };
const otherUser = { id: "u2", role: "user", created_by: "a2" };

test("superadmin views and manages every account but cannot drive others rovers", () => {
  for (const target of [admin, otherAdmin, user, otherUser]) {
    assert.equal(canViewUser(superadmin, target), true);
    assert.equal(canManageUser(superadmin, target), true);
  }
  assert.equal(canDriveRover(superadmin, { user_id: user.id }), false);
  assert.equal(canAssignRover(superadmin, otherAdmin), true);
  assert.equal(canAssignRover(superadmin, superadmin), false);
});

test("admin manages only its own users, not peers or admins", () => {
  assert.equal(canViewUser(admin, user), true);
  assert.equal(canViewUser(admin, otherUser), false);
  assert.equal(canManageUser(admin, user), true);
  assert.equal(canManageUser(admin, otherUser), false);
  assert.equal(canManageUser(admin, admin), true);
  assert.equal(canManageUser(admin, otherAdmin), false);
  assert.equal(canAssignRover(admin, user), true);
  assert.equal(canAssignRover(admin, otherUser), false);
});

test("user sees and manages only itself, and drives only its own binding", () => {
  assert.equal(canViewUser(user, user), true);
  assert.equal(canViewUser(user, otherUser), false);
  assert.equal(canManageUser(user, user), true);
  assert.equal(canManageUser(user, otherUser), false);
  assert.equal(canAssignRover(user, otherUser), false);
  assert.equal(canDriveRover(user, { user_id: user.id }), true);
  assert.equal(canDriveRover(user, { user_id: otherUser.id }), false);
});

test("account creation role is constrained by the actor role", () => {
  assert.equal(roleForNewUser(superadmin, undefined), "admin");
  assert.equal(roleForNewUser(superadmin, "admin"), "admin");
  assert.equal(roleForNewUser(superadmin, "user"), "user");
  assert.throws(() => roleForNewUser(superadmin, "superadmin"));
  assert.equal(roleForNewUser(admin, undefined), "user");
  assert.equal(roleForNewUser(admin, "user"), "user");
  assert.throws(() => roleForNewUser(admin, "admin"));
  assert.throws(() => roleForNewUser(user, "user"));
});

test("role changes require superadmin and never create a superadmin", () => {
  assert.equal(canChangeRole(superadmin, admin, "user"), true);
  assert.equal(canChangeRole(superadmin, admin, "admin"), true);
  assert.equal(canChangeRole(superadmin, admin, "superadmin"), false);
  assert.equal(canChangeRole(superadmin, superadmin, "user"), false);
  assert.equal(canChangeRole(admin, user, "admin"), false);
});
