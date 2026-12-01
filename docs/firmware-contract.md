# Firmware ↔ console contract

This is the authoritative contract shared by the ESP32 firmware, the web
console, and the Render API. All three must agree before hardware testing.

## Topics

| Link | Topic | Direction |
|---|---|---|
| Telemetry | `rover/1/telemetry` | Rover publishes, API subscribes |
| Availability | `rover/1/availability` | Rover LWT + `online`; API subscribes |
| Command | `rover/1/command` | API publishes, rover subscribes |

The rover id comes from `board::ROVER_ID` (`1`). TLS is required on 8883 for
the ESP32 and WSS 8884 for the API.

## Command frames

### Drive command

```text
CMD,<version>,<sequence>,<arm>,<forward>,<turn>,<stop>
```

Example: `CMD,1,7,1,0.500,-0.250,0`

| Rule | Firmware | API validator | Web encoder |
|---|---|---|---|
| Max length | 64 bytes | 64 chars | 64 chars |
| Version | `1` | `1` | default `1` |
| Sequence | uint32, strictly increasing | uint32 | allocated synchronously |
| `arm` / `stop` | `0` or `1` | `0` or `1` | boolean |
| `forward` / `turn` | finite, −1…1 | finite, −1…1 | clamped to −1…1 |

Malformed or out-of-range frames force `SAFE_STOP` on the rover and are rejected
by the API before publish.

### WiFi init

```text
WIFI,<ssid>,<password>
```

SSID and password are trimmed and **may not contain a comma**. Extra commas
are rejected by the encoder, the API validator, and the firmware parser. A
valid frame stores credentials, restarts networking, and forces `DISARMED`;
credential changes are refused while `MANUAL` or `FAULT`.

## Sequence handling

- The client allocates sequences synchronously and serializes sequenced `CMD`
  writes; only one may be in flight.
- While a `CMD` write is pending, the 150 ms drive loop skips ticks instead of
  queueing stale joystick frames. Sequence gaps are valid; order must strictly
  increase.
- The firmware rejects `sequence <= lastSequence` as `REJECT_SEQUENCE` and
  forces `SAFE_STOP`.
- One recovery path exists: after `0xFFFFFFFF`, a STOP frame with sequence `0`
  rolls the session over and forces `DISARMED`. It never engages motors.
- The API emits a state-preserving `COMMAND_ACK_TIMEOUT` warning if no ACK is
  observed; only firmware reports authoritative safety-state transitions.

## Timing

| Parameter | Value | Source |
|---|---|---|
| Drive command cadence | 150 ms while armed; skips ticks while a write is pending | `useRover.ts` |
| Normal drive output slew | 6.0 normalized units per second per side | `board::DRIVE_SLEW_RATE_PER_SECOND` |
| Active-drive command deadman | 500 ms | `board::COMMAND_TIMEOUT_MS` |
| Neutral MANUAL idle disarm | 120 s | `board::IDLE_DISARM_TIMEOUT_MS` |
| API ACK warning timeout | 1500 ms | `ROVER_COMMAND_ACK_TIMEOUT_MS` |
| Telemetry period | 100 ms | `board::TELEMETRY_PERIOD_MS` |
| MQTT reconnect | 5 s when disarmed | `MqttLink::update` |

The output slew applies to normal joystick setpoint changes. STOP, disarm,
disconnect, active-drive deadman, and idle timeout use `Drive::stop()` and
immediately disable the motor-driver enable pins; the slew is not a substitute
for the physical cut-off.

## Safety states

`BOOT_SAFE`, `DISARMED`, `MANUAL`, `SAFE_STOP`, `FAULT` — emitted verbatim in
`STATE`. Reconnect always lands in `DISARMED` with
`EVENT=CONNECTED_REARM_REQUIRED`; motion never resumes automatically.

## Telemetry fields

Every periodic frame includes:

- Identity: `FW`, `STATE`, `EVENT`, `SEQ`, `VALID`
- Sensor validity: `SENSOR_DATA`, `GPS_VALIDITY`, `HEADING_VALIDITY`,
  `BATTERY_VALIDITY`, `ENV_VALIDITY`, `IMU_VALIDITY`, `PRESSURE_VALIDITY`,
  `WIND_VALIDITY`, `CAMERA_VALIDITY`, `STORAGE_VALIDITY`
- GPS: `GPS`, `GPS_FIX`, `GPS_ACC`, `HEADING`, `SPEED`, `SATS`, `AGE_MS`
- Drive echo: `CMD_F`, `CMD_T`
- Power: `BATTERY`, `BATTERY_V`, `BATTERY_A`, `BATTERY_CAP`
- Environment: `TEMP`, `HUMIDITY`, `GAS`, `GAS_STATUS`, `GAS_ALERT`
- Explicitly unavailable: `PITCH`, `ROLL`, `ENC_L`, `ENC_R`, `MOTOR`,
  `PRESSURE`, `WIND`, `CAMERA`, `STORAGE`, `CAM_RES`, `LAST_CAPTURE`
- Link: `RSSI`, `UPTIME_S`

Uninstrumented sensors are sent as textual `unavailable`, never as `0` or a
plausible fabricated value. `AGE_MS=unavailable` when there is no GPS fix.

## Availability

The firmware registers an MQTT LWT: `offline` on abnormal disconnect and a
retained `online` on connect. The API subscribes to the availability topic and
includes `rover` in its SSE `links` event; the console shows it as
**Rover presence**.

## Known gaps

- `MqttLink` currently uses `setInsecure()` for TLS. Pin the Let's Encrypt CA
  before production.
- Hardware timing/jitter and fail-safe evidence still require a bench test with
  the physical stop. See [`firmware-dashboard-todo.md`](firmware-dashboard-todo.md).
