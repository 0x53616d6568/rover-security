# Camera — direct WebRTC feed

The camera is an **external device mounted on the rover** (a phone is the cheapest
build). It streams video straight to the dashboard over an encrypted peer-to-peer
WebRTC link — on the same Wi-Fi the video never leaves the room, and over the
internet it connects directly with STUN (TURN when a network blocks a direct
path). There is no laptop, tunnel, or third-party video service in the path.

The camera device never runs the dashboard and has no motor authority. The
backend is used only to pair the two peers and relay the WebRTC handshake
(offer / answer / ICE); video does not pass through it.

## Architecture

```
phone (camera page /publish)
  │  1. POST /api/camera/publish/claim  {code}      → publisher token
  │  2. GET  /api/camera/publish/:id/events  (SSE)  ← signaling
  │  3. POST /api/camera/publish/:id/signal          → offer / ICE
  │
  │         apps/api  signaling hub (in-memory, per session)
  │           ├─ 6-digit pairing code, single claim, short TTLs
  │           ├─ role-to-role relay only (publisher ↔ viewer)
  │           └─ validation + per-session rate limits
  │
dashboard (console → Camera tab)
  │  1. POST /api/camera/sessions                    → 6-digit code
  │  2. GET  /api/camera/sessions/:id/events (SSE)   ← signaling
  │  3. POST /api/camera/sessions/:id/signal          → answer / ICE
  ▼
  ─────────────── WebRTC media, peer-to-peer ───────────────►
```

The MJPEG proxy is kept as a **LAN/local fallback** (see below).

## Pairing flow

1. In the console, open **Camera** and press **Generate pairing code**. The
   dashboard creates a session and shows a 6-digit code plus a camera-page link.
2. Open that link on the phone (or open `/publish` and type the code). The link
   already carries `?code=`, so the phone can start in one tap.
3. Allow camera access. The phone claims the code, captures the rear camera, and
   sends a WebRTC offer.
4. The dashboard answers and the video appears. Keep the camera page open — the
   phone is the transmitter; closing it ends the stream.
5. **End session** on the dashboard (or **Stop** on the phone) closes the link.

Codes are single-use. The dashboard must generate a new code for each pairing.

### One session, every screen

The session is owned above the tab switch, so it survives navigation:

- Pair on the **Camera** tab.
- The live video then also appears in the cockpit's small **Mast camera** panel
  (3D HUD) and in the classic **ESP32-CAM feed** panel.
- Moving between tabs does **not** tear down the peer connection; the phone keeps
  streaming and the new view attaches to the same `MediaStream`.
- **Sign out** ends the session.

If no session is live, the cockpit panel shows the pairing hint and links back to
the Camera tab.

## Endpoints

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/camera/sessions` | operator cookie | Create a pairing session + code |
| `GET` | `/api/camera/sessions/:id/events` | operator cookie | Viewer signaling SSE |
| `POST` | `/api/camera/sessions/:id/signal` | operator cookie | Viewer → publisher signal |
| `DELETE` | `/api/camera/sessions/:id` | operator cookie | End the session |
| `POST` | `/api/camera/publish/claim` | 6-digit code | Claim a code, receive publisher token |
| `GET` | `/api/camera/publish/:id/events` | `x-camera-token` | Publisher signaling SSE |
| `POST` | `/api/camera/publish/:id/signal` | `x-camera-token` | Publisher → viewer signal |
| `GET` | `/api/camera/stream` | operator cookie | LAN MJPEG fallback proxy |

Signaling messages are `hello`, `offer`, `answer`, `ice`, and `bye`. The server
normalizes them and drops unknown fields, so only known shapes are relayed.

## Security properties

- **No account on the phone.** The 6-digit code is the only credential; it is
  claimed once, expires after 10 minutes, and is rate-limited per client address
  (12 attempts / 5 min).
- **Token in a header, never a URL.** The publisher token travels in
  `x-camera-token`; the SSE client uses `fetch`, not `EventSource`, so it is not
  logged in query strings or proxy access logs.
- **Ownership checks.** Only the operator who created a session (or a
  superadmin) may open its signaling stream, send signals, or end it.
- **Bounded resources.** Max 4 sessions per user, 200 total, 2 clients per role,
  300 signal messages per session per minute. Sessions are in memory and vanish
  on restart.
- **Video is not stored.** No recording, capture, or camera-control path exists;
  the firmware contract is unchanged.
- **ICE servers are server-provided.** The client never chooses arbitrary STUN/
  TURN hosts.

## TURN (for difficult networks)

STUN is always on and covers most home/office networks. Calls that fail behind
symmetric NAT or restrictive mobile networks need a TURN relay. Set:

```
ROVER_TURN_URL=turn:your-turn-host:3478
ROVER_TURN_USER=...
ROVER_TURN_PASS=...
```

When set, the API includes the TURN server in the `iceServers` returned to both
peers. Without it, those networks may fail to connect. TURN relays media, so
choose a host close to the rover.

## MJPEG fallback (LAN / local only)

When the API runs on the camera's own network, the dashboard can proxy an MJPEG
stream directly:

```
GET /api/camera/stream?source=<url-encoded MJPEG URL>
```

- Source must be an IP literal on a private range (10/8, 172.16/12, 192.168/16,
  100.64/10, 127/8, fc00::/7, ::1). Public hosts, hostnames, and link-local /
  metadata addresses are rejected before any request is made.
- The upstream must be `multipart/x-mixed-replace`.
- Frames are shown as `blob:` images, so it works even where `<img>` cannot
  decode MJPEG natively.

This fallback does **not** work from a hosted API: a backend in the cloud cannot
reach a private `192.168.x.x` address. Use WebRTC for Wi-Fi and internet.

## Notes and limits

- The phone page is a separate document (`/publish` in production,
  `/publish.html` in Vite dev). It is deliberately not the dashboard.
- The camera page must be served over HTTPS (or `localhost`) for `getUserMedia`.
  The production console and Vite dev server are both HTTPS.
- The rover telemetry `CAMERA` / `CAM_RES` / `LAST_CAPTURE` fields remain the
  firmware contract for an optional onboard camera; they do not drive this feed.
- Adding camera controls still requires a firmware characteristic and hardware
  validation — do not expose capture from the UI alone.

## Tests

- API: `apps/api/test/cameraSession.test.mjs`, `signalHub.test.mjs`,
  `cameraSignal.test.mjs` cover pairing, relay isolation, validation, and caps.
- Web: `apps/web/src/camera/webrtc/*.test.ts(x)` cover SSE parsing, error
  mapping, token placement, offer/answer, ICE buffering, pairing, and flip.
