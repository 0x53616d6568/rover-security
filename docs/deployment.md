# Deployment: Neon + Render + Vercel

## Live routes

| Purpose | URL |
|---|---|
| Production console | https://roverx.vercel.app |
| Deployment console | https://roverx-rdtsq7s4o-lastrada.vercel.app |
| API service | https://rover-security.onrender.com |
| API / database health | https://rover-security.onrender.com/api/health |

```
Browser ──► Vercel (static React app + /api rewrite)
                 │
                 └──► Render (Express API) ──► Neon PostgreSQL
```

The browser only talks to its own Vercel origin. A Vercel rewrite in
`apps/web/vercel.json` forwards every `/api/*` path to the Render service, so
the session cookie stays same-origin and no CORS or `SameSite=None`
configuration is required. A serverless catch-all function was unreliable for
multi-segment paths such as `/api/auth/me`, so it was replaced by the rewrite.

## 1. Neon (PostgreSQL)

1. Create a Neon project and a database named `rover_users`.
2. Copy the **pooled** connection string from the Neon dashboard. It should
   look like:
   `postgres://USER:PASSWORD@HOST-pooler.REGION.aws.neon.tech/rover_users?sslmode=verify-full`
3. Keep it private. The API applies migrations automatically on boot and
   retries every 15 s if the database is not reachable yet.

This repo also includes Neon CLI infrastructure-as-code:

```powershell
npm i -g neon@latest
neon login
neon init -y --org-id org-summer-butterfly-78450709 `
  --project-id lively-night-23449643 --branch production --services postgres
neon deploy
```

`neon init` links the project (`.neon`, gitignored), writes `neon.ts`, and
pulls the branch env into the root `.env.local` (gitignored). `neon deploy`
re-applies `neon.ts` and re-pulls env. The pulled variables are:

```text
DATABASE_URL              pooled — application queries
DATABASE_URL_UNPOOLED     direct — schema migrations/DDL
NEON_BRANCH, NEON_BRANCH_ID, NEON_FUNCTION_HOST_SUFFIX
```

The API uses `node-postgres` (`pg`), which is the right driver for a
long-running Express service on Render. It reads `DATABASE_URL` for queries
and `DATABASE_URL_UNPOOLED` for migrations, following Neon's pooled-vs-direct
guidance. Local `npm run dev:api` / `npm run start:api` load `.env.local`
automatically via Node's `--env-file-if-exists` flag (Node >= 22).

## 2. Render (API)

Use the included `render.yaml` blueprint, or create a Web Service manually:

| Setting | Value |
|---|---|
| Build command | `npm ci --omit=dev` |
| Start command | `npm run start:api` |
| Health check | `/api/health` |
| Region | any (match Neon for lower latency) |

Set these environment variables in Render:

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `ROVER_BACKEND_HOST` | `0.0.0.0` (Render requires this) |
| `DATABASE_URL` | the Neon pooled URL from step 1 |
| `DATABASE_URL_UNPOOLED` | the Neon direct (no `-pooler`) URL, used for migrations |
| `ROVER_BACKEND_ENCRYPTION_KEY` | generate with `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` |
| `ROVER_COOKIE_SECURE` | `1` |
| `ROVER_COOKIE_SAMESITE` | `lax` |
| `ROVER_CORS_ORIGIN` | leave empty when using the Vercel rewrite |
| `ROVER_MQTT_TELEMETRY_URL` / `_USER` / `_PASS` / `_TOPIC` | telemetry broker (subscribe-only) |
| `ROVER_MQTT_COMMAND_URL` / `_USER` / `_PASS` / `_TOPIC` | command broker (publish-only) |
| `ROVER_COMMAND_ACK_TIMEOUT_MS` | `1500` |

`PORT` is injected by Render; the API reads it automatically. Both MQTT
connections are long-lived and owned by this service — the browser never
receives broker credentials. The API refuses
to boot in production without `ROVER_BACKEND_ENCRYPTION_KEY`.

> Free Render services sleep after inactivity. The first request after a sleep
> can take several seconds, and `/api/health` will report `503` while Neon is
> still cold. Use a paid instance for an always-on demo.

## 3. Vercel (web + proxy)

1. Import the GitHub repository and set **Root Directory** to `apps/web`.
   Vercel then reads `apps/web/vercel.json`, which sets `npm ci`, `npm run build`,
   `dist` as the output directory, and a rewrite from `/api/:path*` to
   `https://rover-security.onrender.com/api/:path*`.
2. No `ROVER_API_ORIGIN` or MQTT variables are needed in Vercel. The rewrite
   targets Render directly, and the backend owns both MQTT brokers.

3. Deploy. The console is served from the Vercel domain and every `/api/*` path
   is forwarded to Render by the rewrite.

If you prefer a direct cross-origin API instead of the proxy, set
`VITE_API_BASE=https://rover-security.onrender.com`, set
`ROVER_CORS_ORIGIN=https://roverx.vercel.app` on Render, and change Render's
`ROVER_COOKIE_SAMESITE` to `none`. Keep `ROVER_COOKIE_SECURE=1`.

## 4. Verify

1. Open `https://rover-security.onrender.com/api/health` (or
   `https://roverx.vercel.app/api/health` through the proxy) — expect
   `{"ok":true,"status":"ok","database":"connected"}`.
2. Sign in with an owner account created through the API or the local console,
   bind a rover MAC, select it, and confirm the command link status.
 3. Confirm the telemetry stream and command link from the console. The Render
    API owns both MQTT connections; the console never sees broker credentials
    and never invents values: missing or stale readings stay marked unavailable.

## Local development against the cloud API

```powershell
# apps/api/.env  (gitignored)
DATABASE_URL=...
ROVER_BACKEND_ENCRYPTION_KEY=...
NODE_ENV=development
ROVER_BACKEND_HOST=127.0.0.1

# apps/web/.env.local (gitignored)
VITE_API_PROXY_TARGET=http://127.0.0.1:8080
```

Then run `npm run dev:api` and `npm run dev` from the repository root.

## Security notes

- Never commit `.env.local`, database URLs, encryption keys, or broker
  credentials. `.env.example` files contain placeholders only.
 - MQTT credentials live only in the Render API environment. The browser uses
   `/api/link/stream` (SSE) and `/api/link/command`, so use dedicated
   least-privilege broker users: subscribe-only for telemetry, publish-only for
   commands.
- A previously committed broker credential still exists in git history
  (`4c808f6`). Rotate it at the broker before going public.
- The physical emergency stop remains independent of any hosted service.
