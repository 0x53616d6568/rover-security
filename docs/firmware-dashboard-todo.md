# Firmware TODO — align telemetry and commands with the dashboard

This is a gap analysis between the operator console contract and the current
firmware in `firmware/`. It is a checklist, not a claim that hardware behavior
has been verified.

## Current contract

- Command frame: `CMD,<version>,<seq>,<arm>,<forward>,<turn>,<stop>`
- WiFi frame: `WIFI,<ssid>,<password>`
- Telemetry: ASCII `key=value;...` frames published to `rover/1/telemetry`
- Commands arrive on `rover/1/command`
- Safety: `BOOT_SAFE`, `DISARMED`, `MANUAL`, `SAFE_STOP`, `FAULT`
- Active-drive firmware timeout: 500 ms without a command → `SAFE_STOP`
- Neutral MANUAL idle timeout: 120 seconds → `DISARMED`
- Backend (Render) now owns both MQTT links and validates frames before publish.

Implementation status: P0/P1 code changes are in firmware build `1.3.0-dashboard`;
hardware verification and P2 hardening items remain open.

`platformio run` succeeds. Resource usage after these changes: RAM 17.3%
(56,732 B of 327,680 B), Flash 91.3% (1,196,969 B of 1,310,720 B). Flash
headroom is tight; check size again before adding features.

## P0 — safety and honest readings

- [x] **Stop inventing battery values.** `rover_controller.cpp` previously
      emitted `BATTERY=95;BATTERY_V=12.1` when the ADC divider was not wired. It
      now emits `BATTERY_VALIDITY=unavailable` and omits the numeric fields.
      The dashboard must never show a fabricated percentage as a real reading.
- [x] **Stop hardcoding pressure and wind.** `PRESSURE=1013`, `WIND=0.0`, and
      `BATTERY_A=1.2` imply measurements that are not instrumented. Add
      `<FIELD>_VALIDITY=unavailable` and emit the value only when a calibrated
      sensor exists.
- [x] **Mark absent sensors explicitly.** Add
      `ENC_L=unavailable`, `ENC_R=unavailable`, `MOTOR=unavailable`, with
      matching validity tokens, until wheel encoders / motor current are fitted.
      Do not leave the dashboard to infer from a missing key.
- [x] **Include `EVENT` and `SEQ` in periodic telemetry.** `report()` emits them
      only on one-off state changes; 10 Hz `sendTelemetry()` frames do not. Add
      `EVENT=<last event>` and `SEQ=<lastSequence_>` to every telemetry frame so
      the console can show the last ACK without depending on a separate frame.
- [x] **Emit the top-level `VALID` flag.** The dashboard parser accepts `VALID=1`
      as well as `SENSOR_DATA=available`. Send both, kept consistent, for
      backward compatibility with older dashboard builds.
- [x] **Fix no-fix GPS age semantics.** The `else` branch of `sendTelemetry()`
      sends `AGE_MS=0`, which can be read as a fresh fix. Omit `AGE_MS` when
      there is no fix and keep `GPS_VALIDITY=unavailable;GPS_FIX=0`.
- [x] **Handle `UINT32_MAX` sequence lockout.** `acceptFrame()` rejects any
      sequence `<= lastSequence_`; a one-time `4294967295` makes every later
      command, including STOP/DISARM, unexecutable until reboot. Define wrap or
      session-rollover behavior while keeping replay protection.
- [ ] **Verify fail-safe paths on hardware.** Record evidence for: 500 ms
      command timeout, BLE/MQTT disconnect, invalid frame, rejected sequence,
      reboot into `BOOT_SAFE`, and the independent physical cut-off.

## P1 — dashboard field completeness

- [x] Add `FW=<firmware version>` from a build-time constant so the console
      stops showing `unknown`.
- [x] Add `RSSI=<dBm>` from the WiFi link when available; otherwise emit
      `RSSI=unavailable`.
- [x] Add `GPS_ACC=<hdop>` from the NMEA sentence when available.
- [x] Add `HEADING_VALIDITY` so a GPS-derived heading is marked unavailable
      when there is no fix, and `IMU_VALIDITY=simulated` stays honest.
- [x] Add `ENV_VALIDITY=available|unavailable` for the DHT11 block. Currently
      real `TEMP`/`HUMIDITY` values are published without a validity token.
- [x] Add explicit camera/storage capability fields even when absent:
      `CAMERA=not configured`, `CAMERA_VALIDITY=unavailable`,
      `STORAGE=unavailable`, `STORAGE_VALIDITY=unavailable`,
      `CAM_RES=N/A`, `LAST_CAPTURE=—`.
- [x] Add `BATTERY_CAP=unavailable` when no calibrated pack is configured.
      The current `5200mAh` is an assumption.
- [x] Keep `CMD_F` / `CMD_T` echoing accepted axes so the console can confirm
      what the rover actually applied.

## P2 — integration hardening

- [ ] Confirm MQTT LWT publishes `offline` on abnormal disconnect and have the
      backend reflect `rover/1/availability` in link status.
- [ ] Keep broker permissions strict: rover publishes telemetry only and
      subscribes commands only; backend uses separate least-privilege users.
      Rotate the previously committed broker credential.
- [ ] Document/authenticate command authority over MQTT. Any client holding the
      command-broker credential can currently drive; constrain with broker ACLs
      and, longer term, a signed command or per-operator topic.
- [ ] Add a firmware-version handshake so the dashboard can warn when a build
      predates a required telemetry field.
- [ ] Capture one serial log and one MQTT payload for every validity branch
      (available, unavailable, invalid, stale, simulated) as acceptance evidence.

## Acceptance criteria

The dashboard and firmware agree when:

1. Every displayed sensor has a unit, validity, and age; missing sensors are
   visibly unavailable, not filled with plausible numbers.
2. A command is acknowledged with `EVENT=ACCEPTED;SEQ=<n>` and the console shows
   that exact sequence.
3. No command frame can be replayed, and `STOP` remains executable at all times.
4. Losing either link, faulting, or hiding the page results in `SAFE_STOP` and
   requires an explicit re-arm; motion never resumes automatically.
