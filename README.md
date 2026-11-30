# RoverX — Phase 1 Plan (v1.2)

This repository is the planning baseline for a supervised, one-week rover demonstration. It is **not** a completed firmware, phone app, or dashboard implementation. The team must record only behavior that has been built and tested on the actual hardware.

## Repository layout

The browser console and management API are npm workspaces:

```text
apps/
  web/   Operator console (React + Vite, installable PWA, 3D cockpit iframe)
  api/   Owner/session/binding API (Express + PostgreSQL)
firmware/       Main ESP32 firmware
firmware2/      Auxiliary firmware
attacks/        Security research workbench (unredacted evidence is gitignored)
docs/           Requirements, architecture, and acceptance notes
```

From the repository root:

```powershell
npm install
npm run dev            # console (https on localhost by default, port 5173)
npm run dev:api        # API on 127.0.0.1:8080
npm run build          # type-check + static build of apps/web
npm run lint
npm test               # web unit tests + API crypto tests
```

PostgreSQL is optional in development: the API still starts and reports degraded
health while it retries migrations. The console then falls back to a
browser-local owner store (`rover-users-fallback`). Never commit `.env.local`,
database files, broker credentials, or encryption keys.

## Confirmed Phase 1 scope

- A normal all-terrain rover, manually guided by an operator from a phone over **local BLE**.
- **One main ESP32** owns motor control, safety state, sensor acquisition, and telemetry aggregation.
- One **ESP32-CAM** is an auxiliary image-capture device; it has no authority over the motors.
- Preserve the sensors actually fitted and validated: GPS, IMU, magnetometer, wheel encoders, DHT22, and electrical measurements only when instrumented. The LiDAR mentioned in the historical blueprint is optional and its presence/interface must be confirmed.
- A phone dashboard shows BLE connection, operating state, faults, and sensor values with units, validity, and age. Missing or stale readings are explicitly marked.
- No Wi-Fi/cloud control, timed route, waypoint, AUTO mode, obstacle avoidance, or intelligent security action in Phase 1.

The second ESP32, intelligent navigation/perception, and the future embedded-security project are **later extensions**, after the Phase 1 platform, power system, telemetry, and stop behavior are reviewed.

## Five-day demonstration plan

| Day | Milestone | Exit evidence |
|---|---|---|
| 1 | Inventory hardware, confirm parts and scope, review pin/power map and test area | Actual inventory and reviewed wiring/risk list; no guessed ratings or pins |
| 2 | Safe bring-up: logic first, motors inactive at boot/reset, verify physical stop | Logged electrical checks and independent stop test before powered movement |
| 3 | BLE manual commands and initial phone dashboard | Authorized, bounded commands; connection/state/fault display; missing sensors marked unavailable |
| 4 | Integration and negative tests | Measured stop-on-timeout; tests for disconnect/reconnect, invalid frames, sensor faults, reboot and camera/SD failure |
| 5 | Freeze and rehearse | Three repeatable, low-speed manual runs, final wiring/build notes and disclosed limitations |

This is a proposed schedule, not a delivery guarantee. If parts, safety checks, or real measurements are unavailable, use a simulator or mocked values clearly labelled as simulated; do not represent them as hardware telemetry.

## Team responsibilities

- **Person 1 — electronics/core firmware:** actual inventory, power and pin map, motor outputs OFF at boot/reset, bounded commands, physical stop and timeout behavior.
- **Person 2 — BLE/phone control:** BLE service, pairing/authorization, joystick, command sequence and state acknowledgement, loss/reconnect tests.
- **Person 3 — dashboard/telemetry/acceptance:** connection/mode/faults, measurement validity and age, integrated test log, camera/SD only if stable.

Integrate daily on a known-good build. First motor tests are with the wheels lifted; ground tests are low-speed in a clear controlled area with a spotter and physical cut-off accessible. A phone STOP is not a substitute for a tested hardware cut-off.

## Documents and deliverables

- [Offline security model documentation](security-model/README.md): simulation,
  features, Isolation Forest training, rules, verified results, reproduction and
  limitations. This is a later-extension experiment, not Phase 1 live enforcement.
- [Revised RoverX requirements and risk analysis v1.2](docs/Cahier_des_charges_RoverX_v1.2.pdf)
- [Five-day project plan PDF](docs/project-plan.pdf)
- [Editable Typst source for the project plan](docs/typst-source/main.typ)
- [Rover blueprint and confirmed-vs-unconfirmed hardware](docs/Rover%20blueprint.md)
- [Wiring schematic / bring-up checklist](docs/wiring-schematic.md)
- [Firmware requirements](docs/firmware.md)
- [Connectivity and loss-of-control behavior](docs/connectivity.md)
- [MQTT split architecture and broker topics](docs/mqtt-architecture.md)
- [Dashboard and telemetry contract](docs/dashboard.md)
- [Firmware TODO — align telemetry and commands with the dashboard](docs/firmware-dashboard-todo.md)
- [Understand Anything onboarding guide](docs/UA_ONBOARDING.md)
- [System architecture — UA dashboard](docs/system-architecture-ua.md)
- [User management & fleet access](docs/user-management.md)
- [ADR-001: Rover control loop and command authority](docs/adr/0001-rover-control-loop.md)
- [Firmware ↔ console contract](docs/firmware-contract.md)
- [Operator console: stack, structure, and UI design](apps/web/README.md)
- [Management API: structure, auth, and environment](apps/api/README.md)
- [Hosting on Neon, Render, and Vercel](docs/deployment.md)
- [Navigation scope and future gate](docs/navigation.md)
- [Security and test checklist](docs/security.md)
- [Attack type registry](docs/attack-types.md)
- [ESP32 flash extraction and NVS credential recovery attack type](attacks/esp32-firmware-extraction/README.md)

## Safety and status

Use only in a controlled demonstration area. Do not expose rover controls to the public internet. Verify component ratings and the physical stop before motor tests. Stop testing on unexpected movement, overheating, or a failed stop path. This plan does not claim production security, safety certification, or completed implementation.
