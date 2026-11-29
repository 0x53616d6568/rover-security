# ADR-001: Rover control loop and command authority

## Status

Accepted — 2026-11-29

## Context

The rover firmware treats the command link as the control boundary. It accepts
bounded frames, requires monotonically increasing sequence numbers, and falls
back to `SAFE_STOP` if no command arrives for 500 ms. The browser is a control
surface, not a second safety controller.

The previous frontend only ran a command interval while the joystick was
active. Releasing the stick sent one neutral frame, then the loop stopped, so
an idle-but-armed operator hit the 500 ms deadman timer and was disarmed
unexpectedly. The Link tab also allowed opening a transport with no rover
binding, which created an authority-free session.

## Decision

1. **Backend-owned MQTT.** Render holds both long-lived broker clients; the
   browser uses same-origin `/api/link/stream` (SSE) and `/api/link/command`.
   Broker credentials never enter the bundle.
2. **One cadence loop while armed.** While `safetyState === MANUAL`, the client
   publishes every 150 ms with the current axes. Idle means neutral keepalive,
   not silence. Releasing the joystick also sends one immediate neutral frame.
   STOP and disarm are explicit and end the loop.
3. **Fail-closed authority.** The Link tab is locked until a rover is selected.
   `connect()` without a rover id is rejected. Only the binding owner may
   connect or disconnect; management roles cannot drive someone else's rover.
4. **Server-side ACK guard.** The API validates every frame, allocates an ACK
   watcher per sequence, and emits `SAFE_STOP` telemetry if no ACK is observed
   within 500 ms.
5. **Sequence ownership stays with the client**, allocated synchronously before
   the async write, so firmware replay protection remains intact.

```mermaid
flowchart LR
  J[Operator / joystick] --> H[useRover hook\n150 ms armed loop]
  H --> C[/api/link/command]
  C --> V[Validate + authorize]
  V --> M[Command MQTT publisher]
  M --> R[ESP32 firmware\n500 ms deadman]
  R --> T[Telemetry MQTT]
  T --> S[Render SSE stream]
  S --> H
  H --> Cockpit[3D cockpit HUD]
```

## Alternatives considered

| Alternative | Why not |
|---|---|
| Browser-direct MQTT | Exposes command credentials; no per-owner authorization; Vercel functions cannot hold the connection. |
| Command only on joystick movement | Fails the firmware deadman timer during normal pause; poor ergonomics. |
| 50 ms command cadence | 10x minimum required rate; more sequence churn, broker load and ACK watchers without better control. |
| Server allocates sequences | Adds a round trip before every write and breaks the existing synchronous replay guarantee. |

## Reliability targets (SRE)

These are targets, not measured results. Instrumentation is still needed.

| SLI | Target |
|---|---|
| Command publish success (healthy link) | ≥ 99% over 30 days |
| ACK observed within 500 ms | ≥ 95% of published drive frames |
| Telemetry freshness | p95 age < 2 s |
| Control-loop jitter | p95 interval deviation < 50 ms |
| Unauthorized drive attempts | 100% rejected |

Golden signals to add: command publish count/latency/errors, ACK miss count,
SSE client count, telemetry age histogram, and rover link state transitions.

## Risks and mitigations

- **Extra idle traffic:** 150 ms neutral keepalives are bounded ASCII frames;
  the backend validates them and firmware already accepts this cadence.
- **ACK watcher growth:** watchers expire after 500 ms and are cleared on ACK.
- **Stale UI after link loss:** SSE `links` events set both links offline and
  the reducer moves to `SAFE_STOP`; no auto-resume on reconnect.
- **Page hidden:** `visibilitychange` sends a software STOP when armed.
- **Unmeasured SLOs:** add counters and a dashboard before treating the targets
  as operational commitments.

## Consequences

The operator can pause with the joystick released while the rover stays armed
and stopped. Idle control is explicit and visible in the cockpit. Commands
remain owner-scoped, bounded, and fail closed.
