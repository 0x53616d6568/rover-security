> Interactive architecture explorer: [`system-architecture-ua.md`](system-architecture-ua.md)

# RoverX Security — Onboarding Guide

> **Freshness note.** This guide and `.ua/knowledge-graph.json` were generated from the source tree at commit `c96e97f` (full hash `c96e97fcf6ab0e3f7065fcf528482e38cdd6805e`). The only later changes are the generated artifacts themselves and this guide, so no application source has drifted since analysis. Re-run `/understand` after substantive source changes to refresh the graph and this guide.

> **Scope note.** RoverX is a security-research baseline and supervised demonstration, not a hardened product. Several documents describe *planned* defenses or *concept* hardware; this guide labels those as such rather than treating them as implemented guarantees. In particular, firmware MQTT TLS currently uses `setInsecure()` pending hardware CA validation — see [Known gaps](#known-gaps-and-planned-defenses).

---

## 1. Project Overview

| Field | Value |
| --- | --- |
| Repository / graph name | `roverx-security` |
| Graph produced | 2026-11-29 at commit `c96e97f` (= HEAD) |
| Graph size | 400 nodes (113 file, 221 function, 30 document, 18 class, 18 config), 818 edges, 10 layers, 15 tour steps |
| Languages | C, C++, CSS, HTML, JavaScript, JSON, Markdown, PlantUML (`puml`), Python, TypeScript, Typst, YAML, plus config/webmanifest/txt |
| Frameworks / tooling | Express, React, Vite, Tailwind CSS, Vitest; also PlatformIO, NimBLE, TinyGPSPlus, PubSubClient, Leaflet, Three.js, Neon/PostgreSQL, pytest |

**Description (from project metadata):** *"RoverX is a security research repository containing ESP32 rover firmware, an operator web console, and a management API for owner, session, and device binding."* The graph warns the project has over 100 source files, so analysis is best approached layer by layer.

**What the project actually is.** `README.md` is the Phase 1 planning baseline — a supervised, one-week rover demonstration, explicitly *not* a finished firmware, phone app, or dashboard, with behavior to be verified on hardware (`CONTRIBUTING.md`). The implemented contract has since evolved: `docs/adr/0001-rover-control-loop.md` (accepted 2026-11-29) defines a **backend-owned MQTT control loop** with an SSE telemetry stream, while BLE remains a local manual transport. Autonomous navigation and waypoints remain out of scope (`docs/navigation.md`). The executable surfaces are:

- **Management API** (`apps/api`) — Express service for identity, rover bindings, MQTT command publishing with ACK guard, and SSE telemetry/link streaming.
- **Operator console** (`apps/web`) — React/Vite PWA with a Fleet-first entry flow, driving cockpit, telemetry cards, and interchangeable transport adapters.
- **Rover firmware** (`firmware/`) — PlatformIO C++ for the primary ESP32 rover; `firmware2/` is a separate read-only BLE scanner used for enumeration exercises.
- **Security model** (`security-model/`) — Python simulator and windowed feature extractor for researching illogical-command defenses, explicitly offline and hardware-unvalidated.

The root `package.json` declares an npm `apps/*` workspace with Node >= 22. Deployment spans Vercel (web + same-origin `/api/:path*` rewrite), Render (API and both MQTT broker clients), and Neon PostgreSQL.

---

## 2. Architecture Layers

The fresh graph defines **10 layers**. They form a pipeline: **docs define the contract → console encodes commands → adapters choose a transport → the API publishes over MQTT (or BLE writes locally) → firmware validates and drives motors → telemetry flows back through the API's SSE stream → Python experiments with defenses offline**.

| Layer | Purpose (from graph) | Key files |
| --- | --- | --- |
| **API Layer** | Express HTTP surface of the management API: application assembly, server bootstrap, route definitions, and authentication/security/error-handling middleware. | `apps/api/src/app.mjs`, `apps/api/src/index.mjs`, `apps/api/src/middleware/{auth,errors,security}.mjs`, `apps/api/src/routes/{auth,health,link,rovers,users}.mjs` |
| **API Core & Data Layer** | Business services, repositories, the Postgres pool and migrations, and shared crypto/HTTP/command helpers, plus environment-driven configuration. | `apps/api/src/config.mjs`, `apps/api/src/db/{migrate,pool}.mjs`, `apps/api/src/lib/{command,crypto,http}.mjs`, `apps/api/src/repositories/{rovers,users}.mjs`, `apps/api/src/services/{authorization,loginGuard,mqtt,serializers,session}.mjs` |
| **Operator Console UI** | React screens and components for the console, including telemetry and control panels, shared UI widgets, app shell, styles, and static PWA assets. | `apps/web/src/main.tsx`, `apps/web/src/App.tsx`, `apps/web/src/features/{rovers,control,telemetry,connection}/*`, `apps/web/src/shared/ui/*`, `apps/web/src/styles/{base,tokens}.css`, `apps/web/public/cockpit.html` |
| **Web Runtime & Protocol Layer** | Client-side state/hooks, BLE transport adapters (backend, Web Bluetooth, demo), and shared command/telemetry protocol definitions. | `apps/web/src/app/{state.ts,useRover.ts}`, `apps/web/src/ble/{types,backendAdapter,webBluetooth,demoAdapter,index}.*`, `apps/web/src/protocol/{command,telemetry,types}.*` |
| **Utility & Tooling Layer** | Cross-cutting helpers such as class-name and telemetry-parsing utilities, plus the one-off administrator bootstrap script. | `apps/web/src/shared/lib/{cn.ts,readings.js}`, `scripts/bootstrap-admin.mjs` |
| **ESP32 Firmware** | C/C++ firmware for the main rover controller and auxiliary ESP32-CAM auditing sketch, with headers, implementations, and entry points. | `firmware/src/{main,rover_controller,ble_control,mqtt_link,drive,gps_module,safety_state}.cpp`, `firmware/include/*.h`, `firmware2/src/main.cpp` |
| **Security Model & Simulation** | Python package that decodes rover command frames into validation features and generates seeded synthetic driving command streams for the security dataset. | `security-model/rover_guard/{features,config}.py`, `security-model/sim/simulate_driving.py` |
| **Test Layer** | Unit and integration tests covering API crypto/authorization, web state/hooks/protocol and BLE adapters, and the Python simulation/feature pipeline. | `apps/api/test/*.test.mjs`, `apps/web/src/{app,ble,protocol}/*.test.*`, `security-model/tests/test_simulation_and_features.py` |
| **Configuration & Build** | Workspace manifests, env templates, TypeScript/Vite/Tailwind/Vitest build settings, Render/Vercel deployment configs, PlatformIO project files, and the Neon branch policy. | `package.json`, `.env.example`, `apps/{api,web}/package.json`, `render.yaml`, `apps/web/vercel.json`, `firmware{2,}/platformio.ini`, `neon.ts`, `docs/typst-source/.typst-*.json` |
| **Documentation** | README and security/team policies, architecture and firmware guides, threat-model diagrams, ADRs, attack write-ups, and Typst report sources. | `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/adr/0001-rover-control-loop.md`, `docs/{firmware-contract,mqtt-architecture,user-management,deployment,attack-types}.md`, `docs/typst-source/*` |

**Cross-layer wiring worth knowing:**

- `apps/web/src/ble/backendAdapter.ts` consumes the API's SSE telemetry/link stream and posts commands to `/api/link/command`; `apps/api/src/services/mqtt.mjs` publishes those frames to the command broker and streams telemetry back to SSE clients.
- The text-frame grammar is implemented independently in `apps/web/src/protocol/command.ts`, `apps/api/src/lib/command.mjs`, and the firmware's `acceptFrame` — all three must agree byte-for-byte.
- `apps/web/vercel.json` rewrites `/api/:path*` to the Render API so browser calls stay same-origin and broker credentials never reach the bundle.
- The docs layer has `documents` edges into firmware, web, API, and root configuration: the written contracts precede the code.

---

## 3. Key Concepts

**Backend-owned MQTT with SSE telemetry.** ADR-001 puts both long-lived broker clients in the Render API. The browser uses same-origin `/api/link/stream` (SSE) and `/api/link/command`; broker credentials never enter the bundle. `useRover.ts` drives a 150 ms armed command loop through `BackendAdapter`, while `services/mqtt.mjs` publishes validated frames with ACK watchers and broadcasts telemetry to SSE clients. Browser-direct MQTT was explicitly rejected because it exposes command credentials and cannot enforce per-owner authority.

**Rover LWT presence.** The firmware registers an MQTT last-will-and-testament on `rover/1/availability`: `offline` on abnormal disconnect and a retained `online` on connect. The API subscribes to that topic and includes rover presence in its SSE `links` event; the console surfaces it as **Rover presence**. Presence is distinct from command-link state and never grants drive authority by itself.

**Comma-rejected WiFi frames.** Wi-Fi provisioning uses `WIFI,<ssid>,<password>`. SSID and password are trimmed and **may not contain a comma**: extra commas are rejected by the web encoder (`protocol/command.ts`), the API validator (`lib/command.mjs`), and the firmware parser (`rover_controller.cpp`). A valid frame stores credentials in NVS, restarts networking, and forces `DISARMED`; credential changes are refused while `MANUAL` or `FAULT`.

**150 ms cadence, active-drive deadman, and idle disarm.** While `safetyState === MANUAL`, the client publishes a bounded frame every 150 ms — idle means a neutral keepalive, not silence — and releasing the joystick sends one immediate neutral frame. A neutral MANUAL session disarms after 120 seconds. Firmware still forces `SAFE_STOP` after 500 ms without a command while drive axes are active (`board::COMMAND_TIMEOUT_MS`). The API reports a missing ACK as `COMMAND_ACK_TIMEOUT` after 1500 ms without inventing a safety-state change (`ROVER_COMMAND_ACK_TIMEOUT_MS`). Sequences are allocated synchronously by the client and must be strictly increasing; replayed or malformed frames are rejected on device.

**Telemetry validity tokens.** Every periodic frame carries `VALID` plus per-sensor tokens (`SENSOR_DATA`, `GPS_VALIDITY`, `HEADING_VALIDITY`, `BATTERY_VALIDITY`, `ENV_VALIDITY`, `IMU_VALIDITY`, `PRESSURE_VALIDITY`, `WIND_VALIDITY`, `CAMERA_VALIDITY`, `STORAGE_VALIDITY`). `parseTelemetry` validates safety state, sequence, and validity tokens; `readings.js` coerces fields and maps validity to UI tones. Uninstrumented sensors are sent as the literal `unavailable`, never as `0` or a fabricated plausible value (`docs/firmware-contract.md`, `docs/dashboard.md`).

**Fleet-first rover selection.** The Link tab is locked until a rover is selected and `connect()` without a rover id is rejected. The Fleet tab is the single entry point to a drive session: clicking your own rover card calls `/api/rover/connect`, initializes the selected transport, and navigates explicitly to the cockpit; there is no automatic tab switch on connection state, and the cockpit's back action returns to Fleet. Disconnected rovers keep controls disabled.

**Three-tier RBAC.** `docs/user-management.md` and `services/authorization.mjs` define **superadmin → admin → user**, stored via `users.created_by`. Only the bootstrap script can create the first superadmin, and additional superadmins cannot be granted through the API. Managers can create/manage users and bind rovers but **cannot drive someone else's rover**: `canDriveRover` grants authority only to the binding owner. Role changes are superadmin-only; only the binding owner may call `/api/rover/connect` or `disconnect`. Identity is carried by HMAC-signed expiring `HttpOnly`/`SameSite=Lax` cookies; passwords use per-user scrypt salts; MAC addresses are AES-GCM encrypted at rest and masked in responses.

**One protocol, three transports.** `BleAdapter` is satisfied structurally by `webBluetooth.ts` (real GATT), `demoAdapter.ts` (synthetic telemetry), and `backendAdapter.ts` (HTTP commands + SSE). `useRover.ts` selects among them so the same UI works against hardware, simulation, or the management backend.

**Safety state machine.** `safety_state.h` defines `BOOT_SAFE`, `DISARMED`, `MANUAL`, `SAFE_STOP`, and `FAULT`, mapped to stable serializable names by `safety_state.cpp`. `rover_controller.cpp` validates frame structure, bounds, sequence, source authorization, and current state before engaging motors; reconnect always lands in `DISARMED` with `EVENT=CONNECTED_REARM_REQUIRED`, and motion never resumes automatically. The console gates motion on connection and `MANUAL` state, with a software STOP (also sent on `visibilitychange`) that does not replace the physical cut-off.

**Identity, crypto, and ownership.** `lib/crypto.mjs` centralizes MAC normalization/derivation/masking, AES-GCM MAC encryption, scrypt password hashing, and HMAC-signed session tokens; `services/session.mjs` issues/verifies cookies; `middleware/auth.mjs` resolves them; `services/loginGuard.mjs` applies per-IP/per-name exponential backoff; `ownedBinding` enforces per-user rover ownership in the routers.

**Reduce-driven UI state.** `apps/web/src/app/state.ts` holds a bounded event log and a pure reducer for connection, telemetry, command, link, and error actions; `useRover.ts` turns frames into state and user-visible events.

**Offline/demo fallbacks.** `features/rovers/management.ts` mirrors API calls into a `localStorage` fallback store so fleet management works without a backend; `public/sw.js` caches OpenStreetMap tiles only. These are demo affordances, not data-authority features.

**Browser bridge and HMR.** `public/cockpit.html` is a standalone Three.js HUD exchanging ARM/STOP/AXES and state with React via `postMessage`; `vite.config.ts` hot-reloads the iframe without dropping the MQTT session. This is a second UI surface with its own trust boundary.

**Known gaps and planned defenses.** `docs/firmware-contract.md` records that `MqttLink` uses `setInsecure()` for TLS: the Let's Encrypt CA must be pinned before production, and the 2026-11-09 audit flags MQTT TLS identity verification as a finding. `docs/ai-powered-broker-and-illogical-command-defense.md` specifies a layered heuristic/kinematic/ML broker with signed `SHIFT_BROKER` migration frames — a design, not shipped code. `security-model/README.md` marks all generated data as **SIMULATED with no hardware validation**, and `data/sim/README.md` forbids feeding simulated CSV into detector training. UML abuse/misuse cases and audit findings record requirements and risks, not verified guarantees.

**Attacker-side material is part of the repo.** `firmware2/src/main.cpp` scans for the `ROVERX` advertisement, connects unpaired, enumerates GATT characteristics, and reads readable ones without writes. `manual mode firmware security/` holds the black-box procedure and a static audit; `docs/attack-types.md` indexes BLE GATT enumeration, illogical MQTT injection, and ESP32 flash/NVS credential recovery.

---

## 4. Guided Tour

The graph's recommended learning path, in order (15 steps):

1. **Project Overview and Scope** — `README.md`, `CONTRIBUTING.md`. The Phase 1 planning baseline: a supervised one-week demonstration, not finished firmware, phone app, or dashboard; npm workspace layout (`apps/web`, `apps/api`), BLE-only manual scope with one main ESP32 plus auxiliary ESP32-CAM, five-day safety-driven schedule, and the rule that behavior must be verified on hardware before being claimed.
2. **Control Loop and Wire Contract** — `docs/adr/0001-rover-control-loop.md`, `docs/firmware-contract.md`, `docs/connectivity.md`. Anchor on the contracts before implementations: backend-owned MQTT, 150 ms armed cadence, fail-closed owner authority, server-side ACK guard, pipe-delimited frames, topics, sequence handling, telemetry fields, and loss-of-control behavior.
3. **Workspaces and Configuration** — `package.json`, `apps/api/package.json`, `apps/web/package.json`, `.env.example`. Node >= 22, centralized dev/build/lint/test scripts, ESM API entry point, React/Vite/Vitest toolchain, and the split between server-side secrets and browser-safe `VITE_*` values. *Lesson: one root install links workspaces; a single `npm run` script delegates to each.*
4. **Firmware Entry and Board Setup** — `firmware/src/main.cpp`, `firmware/platformio.ini`, `firmware/include/board_config.h`, `firmware/include/secrets.h.example`. Small entry point delegating to `RoverController`; compile-time identity/UUIDs/timings/pins; PlatformIO board and libraries; gitignored credential header. *Lesson: headers declare interfaces, `.cpp` files implement them; `*.h.example` keeps real credentials out of git.*
5. **Firmware Safety and Drive Core** — `firmware/src/rover_controller.cpp`, `firmware/include/safety_state.h`, `firmware/src/safety_state.cpp`, `firmware/src/drive.cpp`. Boot, link maintenance, frame validation, explicit safety states, and two BTS7960 PWM channels with fail-safe stop. *Lesson: an enum plus a name mapping makes fail-safe transitions serializable for telemetry.*
6. **Firmware Links and Sensors** — `firmware/src/ble_control.cpp`, `firmware/src/mqtt_link.cpp`, `firmware/src/gps_module.cpp`, `docs/mqtt-architecture.md`. NimBLE server with MAC-based central authorization; publish-only telemetry and subscribe-only command TLS clients with LWT; NMEA fix validity/freshness; separate broker credentials.
7. **API Bootstrap and Middleware** — `apps/api/src/index.mjs`, `apps/api/src/app.mjs`, `apps/api/src/config.mjs`, `apps/api/src/middleware/security.mjs`. MQTT startup, migration retry, readiness-gated listener, graceful shutdown; middleware ordering in the app factory; origin allowlist. *Lesson: middleware order matters — headers and CORS before auth, terminal error handling last.*
8. **Authentication and Session Security** — `apps/api/src/routes/auth.mjs`, `services/loginGuard.mjs`, `services/session.mjs`, `lib/crypto.mjs`, `middleware/auth.mjs`. Login/logout with backoff, signed cookies, scrypt hashing, MAC encryption, and request-user resolution. *Lesson: HMAC-signed cookies give stateless integrity; scrypt makes stolen hashes expensive to crack.*
9. **Fleet Ownership and Authorization** — `docs/user-management.md`, `routes/users.mjs`, `routes/rovers.mjs`, `services/authorization.mjs`, `repositories/rovers.mjs`. Three-tier RBAC, manager scoping, `ownedBinding`, parameterized SQL, and owner-only connect/disconnect.
10. **Command Frames and MQTT Bridge** — `apps/api/src/lib/command.mjs`, `services/mqtt.mjs`, `routes/link.mjs`, `routes/health.mjs`. Frame validation, ACK watchers with 500 ms timeout, SSE telemetry/link streaming, and DB/MQTT readiness — the server half of ADR-001.
11. **Console Shell and Design System** — `apps/web/README.md`, `apps/web/index.html`, `src/main.tsx`, `src/App.tsx`, `public/manifest.webmanifest`. Graphite/amber design system, honest telemetry policy, PWA bootstrap, auth gating, and tab navigation. *Lesson: StrictMode double-invokes development effects, so connection setup must be idempotent.*
12. **Console State and Transport Adapters** — `apps/web/src/app/state.ts`, `app/useRover.ts`, `ble/types.ts`, `ble/webBluetooth.ts`, `ble/backendAdapter.ts`. Pure reducer, imperative connection hook, and interchangeable adapters. *Lesson: the adapter pattern hides transport differences behind one interface.*
13. **Driving UI and Telemetry Display** — `apps/web/src/protocol/command.ts`, `protocol/telemetry.ts`, `features/control/ControlScreen.jsx`, `features/telemetry/TelemetryScreen.jsx`, `shared/lib/readings.js`. Encoding/clamping, validity-token parsing, joystick/keyboard driving, and telemetry cards. *Lesson: parsing is a boundary — raw strings become typed readings plus validity, so the UI can say "unavailable".*
14. **Security Research and Simulated Data** — `docs/attack-types.md`, `firmware2/src/main.cpp`, `manual mode firmware security/ble-unauthenticated-discovery-and-gatt-enumeration.md`, `security-model/sim/simulate_driving.py`, `security-model/rover_guard/features.py`. Read-only BLE enumeration, registered attack types, seeded synthetic streams, and windowed features. *Lesson: seeding makes datasets reproducible; neither the simulator nor the extractor validates hardware or makes an accept/drop decision.*
15. **Deployment and Verification** — `render.yaml`, `apps/web/vercel.json`, `docs/deployment.md`, `apps/web/vitest.config.ts`, `security-model/pytest.ini`. Render API with `/api/health`, same-origin Vercel rewrite, Neon/Render/Vercel verification, and test runners for web and Python. *Lesson: a same-origin rewrite avoids CORS/credential issues; production secrets are synced separately, never committed.*

---

## 5. File Map

Grouped by the fresh graph layers. Paths are relative to the repository root; `[complex]` / `[moderate]` are the graph's file-level complexity ratings (unmarked files are `simple`).

### API Layer (`apps/api`)

- `src/app.mjs` [moderate] — Express factory composing security headers, CORS, auth, and error handling before mounting the auth, health, link, rovers, and users routers.
- `src/index.mjs` [moderate] — Starts the MQTT bridge, retries migration until ready, boots HTTP, graceful shutdown.
- `src/middleware/auth.mjs` — Resolves the signed session/user (required or optional).
- `src/middleware/errors.mjs` — Terminal 404/JSON error mapper.
- `src/middleware/security.mjs` — Security headers and CORS origin allowlist.
- `src/routes/auth.mjs` [moderate] — Login/logout with brute-force checks and session issuance.
- `src/routes/health.mjs` — Public endpoint reporting DB and MQTT readiness.
- `src/routes/link.mjs` [moderate] — Publishes validated command frames over MQTT; streams telemetry and link status via SSE.
- `src/routes/rovers.mjs` [moderate] — Rover CRUD with `ownedBinding` ownership checks.
- `src/routes/users.mjs` [complex] — Role-based user management; managers restricted to their own reports, role changes guarded.

### API Core & Data Layer (`apps/api`)

- `src/config.mjs` [moderate] — Environment-driven ports, keys, cookie flags, CORS, DB SSL; most-depended-on API module.
- `src/db/migrate.mjs`, `src/db/pool.mjs` — One-shot schema migration and pooled/direct DB access with readiness.
- `src/lib/command.mjs` [moderate] — Command-frame format, validation, and ACK parsing shared with the bridge.
- `src/lib/crypto.mjs` [complex] — MAC normalization/AES-GCM, scrypt hashing, HMAC session tokens.
- `src/lib/http.mjs` [moderate] — `ApiError`, JSON senders, async handler wrapper, input parsing.
- `src/repositories/rovers.mjs`, `src/repositories/users.mjs` [moderate] — Parameterized SQL for rover/user records and manager relationships.
- `src/services/authorization.mjs` [moderate] — Central roles: visibility, management, rover assignment, drive authority, role changes.
- `src/services/loginGuard.mjs` — In-memory per-IP/per-name backoff.
- `src/services/mqtt.mjs` [complex] — Dual broker clients, URL validation, ACK watchers, telemetry broadcast to SSE.
- `src/services/serializers.mjs`, `src/services/session.mjs` — Safe API views with masked/encrypted MACs; signed-cookie lifecycle.

### Operator Console UI (`apps/web`)

- `index.html`, `src/main.tsx` — PWA HTML entry; service-worker registration, styles, StrictMode React root.
- `src/App.tsx` [complex] — Auth gate, tab navigation, and screen switching sharing `useRover` state.
- `src/features/rovers/FleetScreen.tsx` [complex], `management.ts` [complex], `managementTypes.ts` — Fleet-first CRUD, role-aware controls, API client with `localStorage` fallback, shared types.
- `src/features/control/ControlScreen.jsx` [complex], `CockpitScreen.jsx` [moderate], `components/Joystick.tsx` [moderate], `components/Compass.jsx` — Driving cockpit, iframe HUD bridge, clamped axes, heading with N/A fallback.
- `src/features/telemetry/TelemetryScreen.jsx` [moderate] and `components/{CameraCard,EnvironmentCard,GpsCard,ImuCard,MapView,PowerCard,TelemetryCard}.jsx` — Validity-aware sensor cards and Leaflet map.
- `src/features/connection/ConnectionScreen.jsx` [complex] — Link state, arm/disarm/demo toggles, Wi-Fi credential provisioning, rover diagnostics.
- `src/features/welcome/WelcomeScreen.jsx` [complex] — Readiness, link status, telemetry age, security posture, event log.
- `src/features/auth/LoginScreen.jsx` [moderate], `src/features/camera/CameraScreen.jsx` [moderate], `src/features/help/HelpScreen.jsx` [moderate] — Login, camera status, operator reference.
- `src/shared/ui/*` — `Button`, `EmptyState`, `Field`, `Metric`, `PageHeader`, `Panel`, `StatusPill` [moderate], `index.ts`.
- `src/styles/base.css` [complex], `tokens.css` [moderate] — Tailwind layers, panel/reading classes, Leaflet overrides; graphite/amber design tokens.
- `public/cockpit.html` [complex] — Standalone Three.js HUD with `postMessage` bridge.
- `public/manifest.webmanifest`, `public/sw.js` — Installable PWA shell and cache-first OSM tile service worker.

### Web Runtime & Protocol Layer (`apps/web/src`)

- `app/state.ts` [moderate] — State shape, initial state, event model, pure reducer with bounded log.
- `app/useRover.ts` [complex] — Connection state, adapter selection, command sequencing, 150 ms armed loop.
- `ble/types.ts`, `ble/index.ts` — Shared `ConnectionStatus`/adapter contract and barrel.
- `ble/backendAdapter.ts`, `ble/demoAdapter.ts`, `ble/webBluetooth.ts` [moderate] — HTTP/SSE, simulated, and real GATT transports.
- `protocol/command.ts`, `protocol/telemetry.ts` [moderate], `protocol/types.ts` — Frame encoders/validation, validity-token parsing, shared types.

### Utility & Tooling Layer

- `apps/web/src/shared/lib/cn.ts` — Conditional class-name joiner.
- `apps/web/src/shared/lib/readings.js` — Safe field coercion, validity flags, and tone mapping.
- `scripts/bootstrap-admin.mjs` [moderate] — One-off superadmin creation/update with scrypt hash.

### ESP32 Firmware (`firmware/`, `firmware2/`)

- `firmware/src/main.cpp` — Brownout detector disabled; delegates setup/loop to `RoverController`.
- `firmware/src/rover_controller.cpp` [complex] — Boots sensors, maintains BLE/MQTT links, validates frames, enforces timeouts, assembles telemetry with availability flags.
- `firmware/src/ble_control.cpp` [moderate] — NimBLE server, MAC-based authorization, bounded command forwarding.
- `firmware/src/mqtt_link.cpp` [complex] — Two static TLS links (publish-only telemetry, subscribe-only command), NVS Wi-Fi credentials, LWT, throttled reconnect, inbound dispatch.
- `firmware/src/drive.cpp` [moderate] — LEDC PWM mixing of axes with safe stop; `gps_module.cpp`, `safety_state.cpp` — NMEA fix validity and stable state names.
- `firmware/include/mqtt_link.h` [complex], `rover_controller.h` [moderate], `board_config.h` [moderate], `ble_control.h`, `drive.h`, `gps_module.h`, `safety_state.h`, `secrets.h.example` — Declarations, compile-time identity/timing/pins, credential template.
- `firmware2/src/main.cpp` [moderate] — Read-only BLE scanner enumerating the `ROVERX` peripheral; `firmware2/platformio.ini` — its build config.

### Security Model & Simulation (`security-model/`)

- `sim/simulate_driving.py` [moderate], `sim/__init__.py` — Seeded, jittered, slew-limited synthetic streams to CSV; no hardware connection.
- `rover_guard/features.py` [moderate] — `CommandFrame` decoding and 14 windowed features; `config.py` — validated `GuardConfig`; `__init__.py` — offline disclaimer.
- `tests/test_simulation_and_features.py` [moderate] — Determinism, slew limits, feature math, frame rejection, CSV round-trips; `pytest.ini`, `requirements-dev.txt`, READMEs.

### Test Layer

- `apps/api/test/crypto.test.mjs`, `command.test.mjs` — Crypto/token and frame/ACK validation; `authorization.test.mjs` [moderate] — superadmin/admin/user rules.
- `apps/web/src/app/state.test.ts`, `useRover.test.tsx`, `ble/demoAdapter.test.ts`, `ble/webBluetooth.test.ts` [complex], `protocol/command.test.ts`, `protocol/telemetry.test.ts` — reducer/hook/adapter/protocol suites.
- `security-model/tests/test_simulation_and_features.py` [moderate] — Offline Python pipeline checks.

### Configuration & Build

- Root `package.json`, `.env.example` — `apps/*` workspaces, Node >= 22, delegated scripts; server secrets vs browser-safe values.
- `apps/api/package.json`, `apps/api/.env.example` — ESM entry and server-side env; `apps/web/package.json`, `apps/web/.env.example` — React 19/Vite/Tailwind/Leaflet/Vitest deps and `VITE_*` values.
- `apps/web/tsconfig*.json`, `postcss.config.js`, `tailwind.config.js` [moderate], `vite.config.ts`, `vitest.config.ts` — Build/type/test settings and cockpit HMR plugin.
- `render.yaml` — Render API blueprint with `/api/health` and `sync: false` secrets; `apps/web/vercel.json` — `/api/:path*` same-origin rewrite.
- `firmware/platformio.ini`, `firmware2/platformio.ini` — ESP32 DevKit/Arduino builds; `neon.ts` — 7-day TTL for non-default branches; `.github/ISSUE_TEMPLATE/task.yml`, `.github/pull_request_template.md`; `docs/typst-source/.typst-*.json`.

### Documentation

- Root: `README.md` [moderate], `CONTRIBUTING.md`, `SECURITY.md`.
- Contracts & guides: `docs/adr/0001-rover-control-loop.md` [moderate], `docs/firmware-contract.md` [moderate], `docs/mqtt-architecture.md` [complex], `docs/connectivity.md` [moderate], `docs/dashboard.md`, `docs/user-management.md` [moderate], `docs/deployment.md` [moderate], `docs/firmware.md` [moderate], `docs/navigation.md`, `docs/wiring-schematic.md`.
- Threat research: `docs/security.md`, `docs/attack-types.md`, `docs/ai-powered-broker-and-illogical-command-defense.md` [complex], `attacks/esp32-firmware-extraction/README.md` [moderate], `manual mode firmware security/*.md` [moderate], `docs/firmware-dashboard-todo.md` [moderate].
- Diagrams & reports: `docs/umlsec/.../{abuse,misuse}-cases-rover.puml` [moderate], `docs/typst-source/{main,report-theme}.typ` [moderate], `docs/Phase 1 Rover – Illustrative System Overview.html` [complex] (concept illustration, not a verified schematic).
- Package docs: `apps/api/README.md` [moderate], `apps/web/README.md` [moderate], `docs/system-architecture-ua.md` [moderate], `security-model/README.md` [moderate], `security-model/data/sim/README.md`.

---

## 6. Complexity Hotspots

The fresh graph rates **17 of 113 file-level nodes as `complex`** (45 `moderate`, 51 `simple`). Across all node types the counts are 35 complex, 103 moderate, 262 simple. Approach these carefully; read their tests and related docs first.

| Hotspot (file-level) | Rating | Why it needs care |
| --- | --- | --- |
| `apps/api/src/lib/crypto.mjs` | complex | MAC encryption, scrypt hashing, and HMAC session signing — the security-critical primitives. |
| `apps/api/src/routes/users.mjs` | complex | Role-based user CRUD with manager scoping and guarded role changes/rover assignment. |
| `apps/api/src/services/mqtt.mjs` | complex | Dual broker clients, ACK watchers with 500 ms timeout, SSE broadcasting, shutdown cleanup. |
| `apps/web/src/app/useRover.ts` | complex | Owns connections, adapter selection, telemetry, command sequencing, and the armed control loop — high fan-in/fan-out. |
| `apps/web/src/ble/webBluetooth.test.ts` | complex | Mocks the Web Bluetooth API across discovery, GATT setup, notifications, and writes. |
| `apps/web/src/App.tsx` | complex | Root shell wiring auth, hook, tabs, and screens; the UI hub. |
| `apps/web/src/features/connection/ConnectionScreen.jsx` | complex | Link status, arm/disarm/demo toggles, Wi-Fi credential validation, rover diagnostics. |
| `apps/web/src/features/rovers/FleetScreen.tsx` + `management.ts` | complex | Fleet CRUD with role-aware controls and dual API/localStorage paths that must stay consistent. |
| `apps/web/src/features/welcome/WelcomeScreen.jsx` | complex | Aggregates readiness, link state, telemetry age, security posture, and events into navigation decisions. |
| `apps/web/src/features/control/ControlScreen.jsx` | complex | Joystick/keyboard input, arming, emergency stop, compass, and live status. |
| `apps/web/src/styles/base.css` | complex | Global style layers, component classes, Leaflet overrides, reduced-motion handling. |
| `apps/web/public/cockpit.html` | complex | Standalone Three.js HUD with a `postMessage` bridge — a second UI surface and trust boundary. |
| `firmware/include/mqtt_link.h` | complex | Declares `MqttEndpoint`/`MqttLink` with publish/subscribe separation, TLS, and LWT. |
| `firmware/src/mqtt_link.cpp` | complex | NVS Wi-Fi credentials, TLS setup with `setInsecure()`, reconnect gating, inbound dispatch. |
| `firmware/src/rover_controller.cpp` | complex | Validates both ingress paths, enforces state/sequence/timeout rules, drives motors, emits telemetry. |
| `docs/Phase 1 Rover – Illustrative System Overview.html` | complex | Large interactive concept illustration; explicitly not a verified schematic. |

The FleetScreen/`management.ts` row covers two complex files, so these 16 rows account for all 17 complex file-level nodes.

The graph also rates these **documents** `complex`: `docs/mqtt-architecture.md` (split-broker contract, credentials, topics, safety behavior) and `docs/ai-powered-broker-and-illogical-command-defense.md` (planned heuristic/kinematic/ML defense with signed `SHIFT_BROKER` migration frames — design, not implementation). Representative `complex` functions include `useRover`, `App`, `ControlScreen`, `CockpitScreen`, `FleetScreen`, `ConnectionScreen`, `WelcomeScreen`, `mqtt.createClient`, `rover_controller.{begin,update,sendTelemetry,acceptFrame}`, `mqtt_link.begin`, and `firmware2.enumerateAndRead`.

**Moderate-risk areas worth a careful pass:** API `app.mjs`/`index.mjs`/`config.mjs`/`command.mjs` and `routes/{auth,link,rovers}.mjs`; the protocol modules `command.ts`/`telemetry.ts`; `state.ts`, the other adapters and reducer/hook tests; `board_config.h`/`rover_controller.h`/`ble_control.cpp`; `features.py`/`simulate_driving.py`; and contract docs `firmware-contract.md`/`user-management.md`/`adr/0001-rover-control-loop.md`. These encode the security-relevant contracts (validation, authorization, timing, configuration, data quality) even when individually rated moderate.

---

*Generated from the `.ua/` knowledge graph via the `/understand-onboard` workflow. Consider committing this guide so teammates can onboard consistently; regenerate it with `/understand` once the graph is refreshed.*
