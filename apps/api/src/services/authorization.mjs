// Authorization is deliberately centralized and role-based. Drive authority
// always stays with the binding owner, independent of management role.
export const ROLES = Object.freeze(["superadmin", "admin", "user"]);

export function roleOf(actor) {
  return ROLES.includes(actor?.role) ? actor.role : "user";
}

export function canViewUser(actor, target) {
  if (!actor || !target) return false;
  const role = roleOf(actor);
  if (role === "superadmin") return true;
  if (role === "admin") {
    return target.id === actor.id || target.created_by === actor.id;
  }
  return target.id === actor.id;
}

export function canManageUser(actor, target) {
  if (!canViewUser(actor, target)) return false;
  if (target.id === actor.id) return true; // anyone may update their own name/password
  const role = roleOf(actor);
  if (role === "superadmin") return true;
  if (role === "admin") return roleOf(target) === "user" && target.created_by === actor.id;
  return target.id === actor.id; // users may update only themselves (name/password)
}

export function canAssignRover(actor, target) {
  if (!canViewUser(actor, target)) return false;
  const role = roleOf(actor);
  if (role === "superadmin") return roleOf(target) !== "superadmin";
  if (role === "admin") return roleOf(target) === "user" && target.created_by === actor.id;
  return target.id === actor.id;
}

export function canDriveRover(actor, binding) {
  return Boolean(actor?.id && binding?.user_id === actor.id);
}

/** Resolve the role allowed for a newly created account. Throws on escalation. */
export function roleForNewUser(actor, requestedRole) {
  const role = roleOf(actor);
  if (role === "user") {
    throw new Error("Users cannot create accounts.");
  }
  if (requestedRole === undefined || requestedRole === null || requestedRole === "") {
    return role === "superadmin" ? "admin" : "user";
  }
  if (!ROLES.includes(requestedRole)) {
    throw new Error("Unknown role.");
  }
  if (role === "superadmin") {
    if (requestedRole === "superadmin") {
      throw new Error("Create additional superadmins with the bootstrap script.");
    }
    return requestedRole === "admin" ? "admin" : "user";
  }
  // Admin may only create ordinary users.
  if (requestedRole !== "user") {
    throw new Error("Admins can only create users.");
  }
  return "user";
}

/** Role changes are tightly constrained: superadmin only, never self, never superadmin. */
export function canChangeRole(actor, target, newRole) {
  if (roleOf(actor) !== "superadmin") return false;
  if (!target || target.id === actor.id) return false;
  return newRole === "admin" || newRole === "user";
}

export function isManager(actor) {
  const role = roleOf(actor);
  return role === "superadmin" || role === "admin";
}
