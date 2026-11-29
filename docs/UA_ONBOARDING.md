> Interactive architecture explorer: [`system-architecture-ua.md`](system-architecture-ua.md)

# RoverX Security — Onboarding Guide

> **Freshness note.** This guide is generated from the repository knowledge graph in `.ua/knowledge-graph.json`, produced at commit `b7f145d`. The current HEAD is `1d7de9a`; the only project-scoped change since the graph was built is `.gitignore` (plus generated `.ua/` artifacts). Content is therefore effectively current, but re-run `/understand` after substantive source changes to refresh it.

> **Scope note.** RoverX is a security-research baseline and supervised demonstration, not a hardened product. Several documents describe *planned* defenses or *concept* hardware; this guide labels those as such rather than treating them as implemented guarantees.

---

## 1. Project Overview

| Field | Value |
| --- | --- |
| Repository / graph name | `roverx-security` |
| Languages | C, C++, CSS, HTML, JavaScript, JSON, Markdown, PlantUML (puml), Python, TypeScript, Typst, YAML, plus config/webmanifest/txt |
| Frameworks / tooling | Express, React, Vite, Tailwind CSS, Vitest; also PlatformIO, NimBLE, TinyGPSPlus, PubSubClient, Leaflet, Three.js, Neon/PostgreSQL, pytest |

**Description (from project metadata):** *"RoverX is a security research repository containing ESP32 rover firmware, an operator web console, and a management API for owner, session, and device binding."* The graph also warns that the project has over 100 source files, so analysis is best approached layer by layer.

**What the project actually is:** a Phase 1 planning-and-demonstration baseline for a supervised, one-week rover project. The confirmed scope is **BLE-only manual control with a single ESP32 as the sole motion authority**; autonomous navigation and waypoints are explicitly out of scope. The repository contains four executable layers plus documentation and test suites:

- **Operator console** (`apps/web`) — React/Vite PWA for driving, telemetry, fleet management, and connection setup.
- **Management API** (`apps/api`) — Express service for owners, sessions, rover bindings, MQTT command relay, and telemetry streaming.
- **Rover firmware** (`firmware/`) — PlatformIO C++ for the real ESP32 rover; `firmware2/` is a separate attacker-side ESP32 used for BLE enumeration exercises.
- **Security model** (`security-model/`) — Python simulator and windowed feature extractor for researching illogical-command defenses, explicitly offline and hardware-unvalidated.

The root `package.json` declares an npm `apps/*` workspace with Node >= 22; deployment spans Vercel (web + same-origin proxy), Render (API), and Neon PostgreSQL, with MQTT handled by the API.

---

## 2. Architecture Layers

The knowledge graph defines seven layers. They form a pipeline: **docs define the contract → web console encodes commands → adapters choose a transport → API/MQTT or BLE carries frames → firmware validates and drives motors → telemetry flows back to the console**, while the Python layer experiments with defenses offline.

| Layer | Purpose | Key entry points |
| --- | --- | --- |
| **Management API** | Express backend for owner authentication, session/device binding, rover command relay over MQTT, HTTP routes, middleware, and PostgreSQL repositories. | `apps/api/src/app.mjs`, `apps/api/src/index.mjs` |
| **Operator Web Console** | React/Vite console with driver-assistance screens, BLE/backend/demo adapters, telemetry protocol, UI kit, styles, and a serverless API proxy. | `apps/web/src/main.tsx`, `apps/web/src/App.tsx`, `apps/web/src/app/useRover.ts` |
| **ESP32 Rover Firmware** | PlatformIO C++ for the primary rover (`firmware/`) and the firmware2 variant (`firmware2/`): controller, drive, BLE control, GPS, MQTT link, safety state. | `firmware/src/main.cpp`, `firmware/src/rover_controller.cpp` |
| **Security Model & Simulation** | Python safety-model and driving simulator: derives features from command frames and validates illogical-action defenses offline. | `security-model/sim/simulate_driving.py`, `security-model/rover_guard/features.py` |
| **Security Research Documentation** | Architecture notes, threat models, attack write-ups, UML misuse/abuse cases, Typst report sources, and editorial skill guides. | `README.md`, `docs/mqtt-architecture.md`, `docs/attack-types.md` |
| **Configuration & Build** | Environment templates, package manifests, TypeScript/Vite/Tailwind/PlatformIO settings, Render descriptor, Neon helper. | `package.json`, `.env.example`, `render.yaml`, `firmware/platformio.ini` |
| **Test Suites** | API crypto/command tests, web protocol/BLE/state tests, and the Python simulator test suite. | `apps/api/test/crypto.test.mjs`, `apps/web/src/protocol/command.test.ts`, `security-model/tests/test_simulation_and_features.py` |

**Cross-layer wiring worth knowing:**

- `apps/web/src/ble/backendAdapter.ts` consumes the API's SSE telemetry endpoint and posts commands over HTTP; the API's `apps/api/src/services/mqtt.mjs` publishes those frames to MQTT and streams telemetry back.
- `apps/web/src/protocol/*` and `apps/api/src/lib/command.mjs` implement the same text-frame grammar independently so the console and API agree byte-for-byte; the firmware re-validates frames on device.
- `apps/web/vercel.json` rewrites `/api/:path*` to the Render API so the console keeps same-origin API calls without exposing broker credentials.
- The docs layer contains `documents` edges into the firmware, web, API, and root configuration, i.e. the written contracts precede the code.

---

## 3. Key Concepts

**One protocol, three transports.** The `BleAdapter` interface (`apps/web/src/ble/types.ts`) is satisfied structurally by `webBluetooth.ts` (real GATT), `demoAdapter.ts` (synthetic telemetry, no hardware), and `backendAdapter.ts` (HTTP commands + SSE telemetry). `useRover.ts` selects among them, so the same UI runs against hardware, simulation, or the management backend.

**Text-frame command/telemetry contract.** Commands and Wi-Fi credentials are serialized as pipe-delimited ASCII frames with version, sequence, arm flag, clamped forward/turn axes, and stop flag (`apps/web/src/protocol/command.ts`), mirrored by strict token/range/length validation and ACK parsing in the API (`apps/api/src/lib/command.mjs`). Telemetry frames are parsed back into typed fields with explicit validity tokens (`apps/web/src/protocol/telemetry.ts`, `types.ts`). Clamping and validation at both ends keep malformed or out-of-range commands away from motors.

**Split MQTT planes and dead-man behavior.** Architecture docs (`docs/mqtt-architecture.md`, `docs/connectivity.md`) define separate publish-only telemetry and subscribe-only command brokers with their own credentials, topic/payload conventions, and dead-man timeout. The firmware's `mqtt_link.cpp` and the API's `mqtt.mjs` realize the two planes; the API tracks ACKs with timeouts and broadcasts telemetry to SSE clients.

**Safety state machine.** `safety_state.h` defines `BOOT_SAFE`, `DISARMED`, `MANUAL`, `SAFE_STOP`, and `FAULT`. `rover_controller.cpp` validates frame structure, sequence, authorization, and current state before applying commands; command timeouts and failsafe paths drive the rover to a safe state. The web console gates motion by connection state and `MANUAL` mode, with Space as emergency stop.

**Honest telemetry.** `docs/dashboard.md` and `apps/web/src/shared/lib/readings.js` distinguish *unavailable*, *invalid*, *stale*, and *simulated* readings. UI cards (`TelemetryCard`, `Metric`, `validityTone`) deliberately show placeholders instead of inventing values; missing GPS, IMU, or camera data is labelled.

**Identity, crypto, and ownership.** `apps/api/src/lib/crypto.mjs` centralizes MAC normalization/encryption (AES-GCM), scrypt password hashing with random salt and constant-time comparison, and HMAC-SHA256 signed expiring session tokens. `services/session.mjs` issues/verifies cookies, `middleware/auth.mjs` resolves them (strict or optional), `services/loginGuard.mjs` throttles failed logins, and route helpers such as `ownedBinding` enforce per-user rover ownership.

**Reduce-driven UI state.** `apps/web/src/app/state.ts` holds a bounded event log and actions for connection, telemetry, safety, commands, links, and errors; `useRover.ts` turns protocol frames into state and user-visible events.

**Offline/demo fallbacks.** `apps/web/src/features/rovers/management.ts` mirrors API calls into a `localStorage` fallback store so fleet management works without a backend; `public/sw.js` caches map tiles for offline use. These are demo affordances, not data-authority features.

**Browser bridge and HMR.** `public/cockpit.html` is a standalone Three.js HUD that exchanges commands/state with the React parent via `postMessage`; `vite.config.ts` adds a plugin that broadcasts an HMR event so the iframe reloads without dropping the MQTT session. `CockpitScreen.jsx` hosts that iframe.

**Planned vs implemented defenses.** `docs/ai-powered-broker-and-illogical-command-defense.md` specifies a layered heuristic/kinematic/ML broker with signed `SHIFT_BROKER` migration frames — a design, not shipped code. `security-model/README.md` marks all generator output as **SIMULATED with no hardware validation**, and `security-model/data/sim/README.md` forbids feeding simulated CSV into detector training. UML abuse/misuse cases and the audit findings likewise record requirements and risks, not verified guarantees.

**Attacker-side material is part of the repo.** `firmware2/src/main.cpp` is an ESP32 that scans for the ROVERX peripheral, connects unpaired, and enumerates GATT; `manual mode firmware security/` holds read-only procedures and a static audit. `docs/attack-types.md` indexes BLE GATT enumeration, illogical MQTT injection, and ESP32 flash/NVS credential recovery with status and mitigations.

---

## 4. Guided Tour

Follow the graph's recommended 15-step learning path:

1. **Project Overview** — `README.md`. Start here: Phase 1 scope, npm workspace layout (`apps/web`, `apps/api`), BLE-only manual control with a single ESP32, five-day milestones, and team responsibilities.
2. **Workspace & Configuration** — `package.json`, `.env.example`. See how the workspaces are wired and where secrets (database URLs, encryption key, cookie/CORS policy, MQTT broker credentials) are expected to come from. Never commit real values.
3. **Connectivity & Architecture Docs** — `docs/mqtt-architecture.md`, `docs/connectivity.md`, `docs/dashboard.md`. Learn the split command/telemetry planes, BLE fallback, dead-man timeout, topic/payload conventions, and telemetry data-quality rules *before* reading code.
4. **Shared Command & Telemetry Protocol** — `apps/web/src/protocol/command.ts`, `types.ts`, `telemetry.ts`, `apps/api/src/lib/command.mjs`. The contract becomes concrete: framing, clamping, safety validation, parsing, and ACKs.
5. **Web Console Bootstrap** — `apps/web/src/main.tsx`, `App.tsx`. React root plus the high-fan-out shell that wires auth, the rover hook, tabs, and feature screens.
6. **Rover State & Hook** — `apps/web/src/app/useRover.ts`, `state.ts`. The central hook and reducer: connection state, telemetry subscriptions, safety heartbeats, command callbacks, bounded event log.
7. **Interchangeable BLE Adapters** — `apps/web/src/ble/types.ts`, `webBluetooth.ts`, `demoAdapter.ts`, `backendAdapter.ts`. Understand structural typing: any object with the required methods satisfies `BleAdapter` without an `implements` clause.
8. **API Composition & Entry Point** — `apps/api/src/app.mjs`, `index.mjs`. Express factory and process lifecycle: MQTT startup, migration retry, readiness-gated listener, graceful shutdown.
9. **Identity, Crypto & Sessions** — `apps/api/src/lib/crypto.mjs`, `services/session.mjs`, `middleware/auth.mjs`, `services/loginGuard.mjs`. The API's highest fan-in/fan-out cluster; HMAC token lesson and scrypt password protection.
10. **Persistence Layer** — `apps/api/src/db/pool.mjs`, `repositories/rovers.mjs`, `repositories/users.mjs`. Connection pools, owner/rover lookup, upserts, and connection-state updates.
11. **MQTT Command Relay & Telemetry** — `apps/api/src/services/mqtt.mjs`, `routes/link.mjs`. Dual broker clients, link state, command publishing with ACK tracking, and SSE telemetry — the server-side realization of step 3.
12. **ESP32 Rover Firmware** — `firmware/src/main.cpp`, `rover_controller.cpp`, `ble_control.cpp`, `include/board_config.h`. Entry point → controller → NimBLE GATT server, with compile-time pin/UUID/version constants in one header.
13. **Security Model & Simulation** — `security-model/rover_guard/features.py`, `security-model/sim/simulate_driving.py`, `security-model/README.md`. Reproducible synthetic command streams and 14-feature window extraction; outputs explicitly simulated.
14. **Threat Model & Attack Workbench** — `docs/attack-types.md`, `docs/ai-powered-broker-and-illogical-command-defense.md`, `attacks/esp32-firmware-extraction/README.md`, `firmware2/src/main.cpp`. Connect the simulator to concrete adversaries; distinguish planned from implemented defenses.
15. **Deployment & Build** — `render.yaml`, `apps/web/vercel.json`, `firmware/platformio.ini`, `docs/deployment.md`. How the pieces ship across Neon, Render, Vercel, and PlatformIO, with post-deploy verification.

---

## 5. File Map

Grouped by layer. Paths are relative to the repository root.

### Management API (`apps/api`)

- `src/app.mjs` — Express factory composing security headers, JSON parsing, auth, health/feature routers, and DB readiness probe.
- `src/config.mjs` — Environment-driven config: HTTP, CORS/cookie policy, DB SSL, and MAC/session encryption keys.
- `src/index.mjs` — Process entry: starts MQTT, retries migration, launches readiness-gated HTTP server, graceful shutdown.
- `src/db/migrate.mjs` — Startup schema migration through a dedicated pool; flags DB ready on success.
- `src/db/pool.mjs` — Application and migration `pg` pools with readiness tracking, ping, graceful close.
- `src/lib/command.mjs` — Command-frame validation and ACK parsing with strict token/range/length rules.
- `src/lib/crypto.mjs` — MAC normalization/encryption, scrypt hashing, HMAC-signed expiring session tokens.
- `src/lib/http.mjs` — JSON responses, API error class, async route wrapper, validated field readers, cookie parsing.
- `src/middleware/auth.mjs` — Resolves signed session cookie into a request user (strict or optional).
- `src/middleware/errors.mjs` — 404 and central error middleware mapping API/validation errors to JSON.
- `src/middleware/security.mjs` — Security response headers and CORS origin allow-listing.
- `src/repositories/users.mjs` — Account lookup/creation/listing and active-rover assignment.
- `src/repositories/rovers.mjs` — Rover lookup, owner listing, upsert, deletion, connection-state updates.
- `src/routes/auth.mjs` — Login, logout, session endpoints with brute-force throttling and serialization.
- `src/routes/health.mjs` — Public liveness endpoint.
- `src/routes/link.mjs` — Rover linking and live telemetry over SSE; forwards validated command frames to MQTT.
- `src/routes/rovers.mjs` — Rover CRUD/connection operations with per-user ownership enforcement.
- `src/routes/users.mjs` — User administration: listing, creation, active-rover changes, rover binding.
- `src/services/loginGuard.mjs` — In-memory failed-login throttling and temporary locks.
- `src/services/mqtt.mjs` — Dual broker clients, link state, command publish with ACK tracking, telemetry broadcast, SSE clients.
- `src/services/serializers.mjs` — Strips sensitive user fields; decrypts/masks rover MACs; MAC encryption helper.
- `src/services/session.mjs` — Issues, verifies, and clears HMAC-based signed-cookie sessions.
- `test/command.test.mjs` — Command validation/ACK tests: malformed frames, bounds, valid inputs.
- `test/crypto.test.mjs` — MAC crypto, password hashing/verification, and signed token tests.
- `.env.example`, `package.json`, `README.md` — API env template, `@rover/api` manifest, and API contract/run guide.

### Operator Web Console (`apps/web`)

**App shell and state**
- `src/main.tsx` — Mounts React root, renders `App`, imports base/token stylesheets.
- `src/App.tsx` — Top-level shell: auth state, rover hook, tab navigation, active screen, responsive nav/more menu.
- `src/app/useRover.ts` — Core hook: connection state, telemetry subscriptions, safety heartbeats, all command callbacks.
- `src/app/state.ts` — Reducer state model with bounded event log and connection/telemetry/safety/command/link/error actions.

**Protocol and adapters**
- `src/protocol/command.ts` — Drive/Wi-Fi command serialization with axis clamping and safety validation.
- `src/protocol/telemetry.ts` — Telemetry frame parsing, validity normalization, human-readable age formatting.
- `src/protocol/types.ts` — Shared telemetry fields, validity tokens, safety states, payload types.
- `src/ble/types.ts` — BLE status types and the `BleAdapter` contract.
- `src/ble/index.ts` — Barrel re-export of adapters and contract.
- `src/ble/webBluetooth.ts` — Real Web Bluetooth GATT adapter.
- `src/ble/demoAdapter.ts` — In-browser simulated adapter emitting synthetic telemetry and enforcing command frames.
- `src/ble/backendAdapter.ts` — Adapter over API SSE telemetry and HTTP command endpoints.

**Feature screens**
- `src/features/welcome/WelcomeScreen.jsx` — Landing screen: readiness, telemetry freshness, recent events, navigation shortcuts.
- `src/features/auth/LoginScreen.jsx` — Name/password login form with validation, busy/error feedback.
- `src/features/connection/ConnectionScreen.jsx` — BLE/MQTT link state, rover identity, arm/disarm/demo controls, Wi-Fi credential form.
- `src/features/control/ControlScreen.jsx` — Primary drive cockpit: camera, map, joystick, compass, battery, telemetry; WASD/arrows and Space ESTOP, gated by `MANUAL`.
- `src/features/control/CockpitScreen.jsx` — Hosts the Three.js HUD iframe; forwards arm/stop/axes via `postMessage`; keyboard shortcuts with HMR handling.
- `src/features/control/components/Joystick.tsx` — Pointer-driven virtual joystick with circular clamping and neutral reset.
- `src/features/control/components/Compass.jsx` — Rotating compass needle with cardinal labels and N/A fallback.
- `src/features/camera/CameraScreen.jsx` — Camera stream/storage/resolution/last-capture status from telemetry.
- `src/features/telemetry/TelemetryScreen.jsx` — Sensor card grid, validity/age pills, severity-styled event log.
- `src/features/telemetry/components/`: `GpsCard.jsx` (map + fix data), `ImuCard.jsx` (heading/pitch/roll), `EnvironmentCard.jsx` (temp/humidity/pressure/wind), `PowerCard.jsx` (charge/voltage/current), `CameraCard.jsx` (stream/storage), `MapView.jsx` (Leaflet + Esri imagery), `TelemetryCard.jsx` (shared validity-aware tile).
- `src/features/rovers/FleetScreen.jsx` — Admin screen for users and rovers: create/delete/connect/refresh.
- `src/features/rovers/management.ts` — API client for auth/users/rovers with `localStorage` fallback store.
- `src/features/rovers/managementTypes.ts` — Types for users, rover records, fallback store shape.
- `src/features/help/HelpScreen.jsx` — Operator reference: shortcuts, safety rules, transport model.

**Shared UI, styles, assets, tests**
- `src/shared/lib/readings.js` — Safe telemetry value extraction and validity→tone mapping.
- `src/shared/lib/cn.ts` — Conditional class-name joiner used by all shared components.
- `src/shared/ui/index.ts` — Barrel for the UI kit; components: `Button.tsx`, `EmptyState.tsx`, `Field.tsx` (Field/Input), `Metric.tsx`, `PageHeader.tsx`, `Panel.tsx` (Panel/PanelHeader), `StatusPill.tsx`.
- `src/styles/base.css` — Tailwind layers, IBM Plex fonts, dark theme, panel/reading/event styles, Leaflet overrides, reduced motion.
- `src/styles/tokens.css` — Color palette, typography, radii, shadows, motion custom properties.
- `index.html` — Dark-theme HTML entry mounting React into `#root`.
- `vercel.json` — Web build commands, `dist` output, and the `/api/:path*` rewrite to Render.
- `public/cockpit.html` — Standalone Three.js HUD with joystick/ARM/DISARM/ESTOP and `postMessage` bridge.
- `public/manifest.webmanifest`, `public/sw.js` — PWA manifest and offline map-tile service worker.
- `postcss.config.js`, `tailwind.config.js`, `vite.config.ts`, `vitest.config.ts`, `tsconfig*.json`, `.env.example`, `package.json`, `README.md` — Build/test/type config and env template.
- Tests: `src/app/state.test.ts`, `src/app/useRover.test.tsx`, `src/ble/demoAdapter.test.ts`, `src/ble/webBluetooth.test.ts`, `src/protocol/command.test.ts`, `src/protocol/telemetry.test.ts`.

### ESP32 Rover Firmware (`firmware/`, `firmware2/`)

- `firmware/src/main.cpp` — Arduino entry: disables brownout detector, delegates to controller lifecycle.
- `firmware/src/rover_controller.cpp` — Central controller: validates BLE/MQTT frames, state machine/sequence rules, drives motors, emits telemetry.
- `firmware/src/ble_control.cpp` — NimBLE GATT server: command/status characteristics, callbacks, authorization gate.
- `firmware/src/drive.cpp` — LEDC PWM setup; converts axes to per-side outputs with fail-safe stop.
- `firmware/src/mqtt_link.cpp` — WiFi credentials and TLS MQTT link: reconnect, telemetry publish, inbound topic dispatch.
- `firmware/src/gps_module.cpp` — TinyGPS++ wrapper with fix validity/age helpers.
- `firmware/src/safety_state.cpp` — Canonical safety-state string mapping for logs/telemetry.
- `firmware/include/`: `rover_controller.h`, `ble_control.h`, `drive.h`, `mqtt_link.h`, `gps_module.h`, `safety_state.h`, `board_config.h` (compile-time pins/UUIDs/timings), `secrets.h.example` (credential placeholders).
- `firmware/platformio.ini` — ESP32 platform, Arduino framework, upload settings, NimBLE/TinyGPSPlus/PubSubClient/DHT/sensor libraries.
- `firmware2/src/main.cpp` — Attacker-side ESP32: scans for ROVERX, connects unpaired, enumerates GATT, logs readable characteristics.
- `firmware2/platformio.ini` — Build config for the attacker-side variant.

### Security Model & Simulation (`security-model/`)

- `sim/simulate_driving.py` — Reproducible synthetic driving streams with jitter/slew/phases; CSV CLI.
- `sim/__init__.py` — Package marker; never connects to hardware.
- `rover_guard/features.py` — Windowed feature extraction (`CommandFrame`, `FeatureWindow`, `WindowFeatureExtractor`) and CSV CLI.
- `rover_guard/config.py` — Frozen, validated `GuardConfig` tuning parameters.
- `rover_guard/__init__.py` — Package marker with hardware-validation disclaimer.
- `tests/test_simulation_and_features.py` — Offline pytest suite: reproducibility, slew limits, config validation, feature correctness, CSV round-trips.
- `pytest.ini`, `requirements-dev.txt`, `README.md`, `data/sim/README.md` — Test config, dev dependency pin, 14-feature documentation, and "simulated data only" notice.

### Security Research Documentation

- Root: `README.md` (Phase 1 baseline), `CONTRIBUTING.md` (workflow/safety rules), `SECURITY.md` (safety and disclosure policy).
- Architecture/contracts: `docs/Rover blueprint.md` (concept hardware blueprint), `docs/connectivity.md`, `docs/mqtt-architecture.md`, `docs/dashboard.md`, `docs/firmware.md`, `docs/wiring-schematic.md`, `docs/navigation.md`, `docs/firmware-dashboard-todo.md` (gap checklist), `docs/deployment.md`.
- Threat/attack research: `docs/security.md`, `docs/attack-types.md`, `docs/ai-powered-broker-and-illogical-command-defense.md` (planned broker defense), `attacks/esp32-firmware-extraction/README.md`, `manual mode firmware security/ble-unauthenticated-discovery-and-gatt-enumeration.md`, `manual mode firmware security/rover-security-audit-2026-11-09.md`.
- Diagrams/reports: `docs/umlsec/.../abuse-cases-rover.puml`, `docs/umlsec/.../misuse-cases-rover.puml`, `docs/typst-source/main.typ`, `report-theme.typ`, `.typst-*.json`, `README.md`, and `docs/Phase 1 Rover – Illustrative System Overview.html` (concept illustration, not verified wiring).
- Package docs: `apps/api/README.md`, `apps/web/README.md`; editor guides under `.opencode/skills/`; GitHub templates `.github/ISSUE_TEMPLATE/task.yml`, `.github/pull_request_template.md`.

### Configuration & Build (root)

- `package.json` — npm workspaces (`apps/*`), Node >= 22, delegated dev/build/lint/test scripts, Neon dependencies.
- `.env.example` — Root env template for Vercel console and Render API; warns never to commit secrets.
- `render.yaml` — Render Blueprint for the API: build/start commands, health check, injected secrets with `sync: false`.
- `vercel.json` — Web build commands, `dist` output, and `/api` rewrite (no serverless proxy function).
- `neon.ts` — Neon branch policy: auth disabled, non-default branches expire after seven days.
- `.github/ISSUE_TEMPLATE/task.yml`, `.github/pull_request_template.md` — Contribution templates.

---

## 6. Complexity Hotspots

The graph rates 16 file-level nodes as `complex` (66 `moderate`, 78 `simple`). Approach these carefully; read their tests and the related docs first.

| Hotspot | Why it needs care |
| --- | --- |
| `apps/web/src/app/useRover.ts` | Core hook owning connections, telemetry, heartbeats, and every command callback across adapters — high fan-in/fan-out. |
| `apps/web/src/App.tsx` | Top-level shell wiring auth, hook, tabs, and screens; high fan-out makes it the UI hub. |
| `apps/web/src/features/control/ControlScreen.jsx` | Drive cockpit combining panels, key bindings, and `MANUAL`-gated emergency stop. |
| `apps/web/src/features/connection/ConnectionScreen.jsx` | Link state, identity, arm/disarm, demo mode, and inline Wi-Fi credential validation. |
| `apps/web/src/features/welcome/WelcomeScreen.jsx` | Aggregates readiness, telemetry freshness, and events into navigation decisions. |
| `apps/web/src/features/rovers/FleetScreen.jsx` + `management.ts` | User/rover CRUD with API-plus-localStorage fallback paths; dual code paths must stay consistent. |
| `apps/web/src/ble/webBluetooth.test.ts` | Mocks the Web Bluetooth API across discovery, GATT setup, notifications, and writes. |
| `apps/web/public/cockpit.html` | Standalone Three.js HUD with `postMessage` bridge — a second UI surface with its own trust boundary. |
| `firmware/src/rover_controller.cpp` | Validates frames from two ingress paths, enforces state/sequence rules, drives motors, emits telemetry. |
| `firmware/src/ble_control.cpp` | NimBLE GATT callbacks with MTU/read/write/subscribe handling and a callback-level authorization gate. |
| `firmware/src/mqtt_link.cpp` | WiFi persistence, TLS setup, reconnect logic, inbound dispatch on a second link. |
| `docs/mqtt-architecture.md` + `docs/ai-powered-broker-and-illogical-command-defense.md` | Define the split-broker contract and a planned defense with signed `SHIFT_BROKER` frames — dense, and part of it is design rather than implementation. |
| `docs/Phase 1 Rover – Illustrative System Overview.html` | Large interactive concept illustration; explicitly not a verified schematic. |
| `.opencode/skills/platformio/SKILL.md` | Extensive build/reference material; consult selectively rather than reading end-to-end. |

**Moderate-risk areas worth a careful pass:** the API's `app.mjs`/`index.mjs`/`config.mjs`/`crypto.mjs`/`command.mjs`/`mqtt.mjs` and `routes/{auth,rovers,users}.mjs`; the protocol modules `command.ts`/`telemetry.ts`; `state.ts` and the other adapter tests; `board_config.h`/`mqtt_link.h`/`rover_controller.h`; and the Python `features.py`/`simulate_driving.py` pair. These encode the security-relevant contracts (validation, authorization, configuration, and data quality) even when individually rated moderate.

---

*Generated from the `.ua/` knowledge graph via the `/understand-onboard` workflow. Consider committing this guide so teammates can onboard consistently; regenerate it with `/understand` once the graph is refreshed.*
