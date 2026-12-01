# User management & fleet access

RoverX uses a strict three-tier hierarchy. Management authority and drive authority are separate: a manager can bind and revoke rovers, but only the account a rover is bound to may drive it.

## Roles

| Role | Created by | Can do |
|---|---|---|
| **Superadmin** | Bootstrap script only | Create/manage admins and users, change roles, view all accounts and rovers, revoke any binding |
| **Admin** | Superadmin | Create/manage users, bind/unbind rovers for those users, view their users' fleets |
| **User** | Admin | View and drive only the rovers bound to their own account |

The hierarchy is stored as `users.created_by`. Superadmin has `created_by = NULL`.

Invariants:
- Only the binding owner can call `/api/rover/connect` or `disconnect`.
- Admins cannot view or manage peer admins, superadmins, or other admins' users.
- Users cannot create accounts or manage anyone except their own name/password.
- Additional superadmins cannot be created through the API; use the bootstrap script.

## Bootstrap the first superadmin

There is no public sign-up. After the API has run its migrations at least once:

```powershell
$env:BOOTSTRAP_ADMIN_NAME = "superadmin"
$env:BOOTSTRAP_ADMIN_PASSWORD = "a-strong-unique-password"
npm run bootstrap:admin
Remove-Item Env:BOOTSTRAP_ADMIN_NAME, Env:BOOTSTRAP_ADMIN_PASSWORD
```

The script inserts a `superadmin` directly into PostgreSQL using a parameterized query and scrypt password hash. It refuses to overwrite an existing account name. Store the password in a secret manager, not in the repo.

## API contract

All routes require the `rover-auth` session cookie.

| Method | Path | Authority |
|---|---|---|
| `GET` | `/api/users` | Returns accounts visible to the caller |
| `POST` | `/api/users` | Superadmin → admin; admin → user; body `{ name, password, role? }` |
| `GET` | `/api/users/:id` | Caller can view the target |
| `PATCH` | `/api/users/:id` | Name/password for self or managed account; role change superadmin-only |
| `DELETE` | `/api/users/:id` | Caller can manage target; self-delete forbidden |
| `GET` | `/api/users/:id/rovers` | Visible accounts; includes `canManage` |
| `POST` | `/api/users/:id/rovers` | Caller can assign to target; body `{ mac }` |
| `DELETE` | `/api/users/:id/rovers/:roverId` | Caller can assign to target |
| `POST` | `/api/rover/connect` / `disconnect` | **Binding owner only** |

Authorization rules are centralized in `apps/api/src/services/authorization.mjs` and covered by `apps/api/test/authorization.test.mjs`.

## Fleet screen

The Fleet tab is the single place to manage access and enter a drive session:

1. **Managers** see account CRUD panels and a rover-assignment form.
2. **Every visible user** is shown with their rovers as compact cards:
   - masked MAC, short rover id, rover presence, lease state, owner name;
   - presence pill (`Online` / `Offline` / `Unknown`) derived from MQTT LWT / telemetry freshness, not the DB lease;
   - drivers see “Click to open cockpit” only when the rover is online; offline/unknown rovers cannot be opened.
3. Clicking your own online rover card:
   - calls `/api/rover/connect` to mark the backend binding active;
   - initialises the selected MQTT/backend transport;
   - navigates explicitly to the 3D cockpit. A stale lease can be released without opening the cockpit.
4. Browser Back and the cockpit back arrow return to the previous dashboard tab,
   falling back to Fleet when no earlier dashboard tab exists.

There is no automatic tab switch based on connection state — the operator's click is the only transition into the cockpit.

## Security decisions

- Passwords: per-user scrypt salt; never stored in plaintext.
- Sessions: HMAC-SHA256 signed, expiring, `HttpOnly` + `SameSite=Lax` cookie.
- SQL: positional parameters only.
- Login: in-process rate limiting; generic error messages that do not reveal account existence.
- MAC values: AES-256-GCM encrypted at rest, masked in every response.
- Role changes: superadmin only; `superadmin` cannot be granted via API.

## Verification

```powershell
npm test              # includes role authorization unit tests
npm run build
```

The end-to-end API check exercised: bootstrap, superadmin→admin creation, admin→user creation, scoped listings, blocked privilege escalation, rover binding, owner-only connect/disconnect, self rename, and managed deletion.
