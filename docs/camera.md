# Camera MVP — external camera preview

Phase 1 has no camera-control characteristic and no ESP32-CAM requirement. The
camera is an **external device** mounted on the rover (a phone taped to the top is
the cheapest MVP), and the dashboard only *previews* its video. The camera device
never runs the dashboard and has no motor authority.

## Architecture

```
camera device (phone / IP camera)
  └─ MJPEG stream  http://<LAN-IP>:<port>/video
        │  (LAN)
        ▼
apps/api  GET /api/camera/stream?source=<url-encoded MJPEG URL>
  ├─ session auth (same cookie as the rest of the console)
  ├─ SSRF allowlist: private LAN ranges only (10/8, 172.16/12, 192.168/16,
  │  100.64/10, 127/8, fc00::/7, ::1); link-local/metadata addresses rejected
  └─ streams the upstream multipart/x-mixed-replace response through
        │  (same-origin /api rewrite)
        ▼
apps/web  Camera view
  └─ src/camera/ source adapter
       ├─ PhoneCameraSource  (MJPEG over the backend proxy)
       └─ useCameraSource    (start/stop, JPEG frame → blob URL)
```

The source adapter is the extension point: a future local (`getUserMedia`) or
RTSP/WebRTC source can be added behind the same `useCameraSource` shape without
touching the camera screen's layout.

## Setup (MVP: phone as the external camera)

1. Mount the phone (or any camera) at the top of the rover so it looks forward.
2. On the phone, start an MJPEG streamer — e.g. **IP Webcam** (Android). Keep the
   phone on the same Wi-Fi network as the operator device. The phone does **not**
   need the dashboard open; it only streams.
3. Note the stream URL, e.g. `http://192.168.1.42:8080/video`.
4. In the console: **Camera** → paste the URL → **Connect camera**. The first
   frame marks the feed live; **Stop feed** closes the stream.

## Notes and limits

- The stream must be MJPEG (`multipart/x-mixed-replace`). RTSP/WebRTC sources are
  out of scope for this MVP.
- The URL must be an IP literal on a private LAN range. Public hosts, hostnames,
  and link-local/metadata addresses are rejected before any network request.
- Frames are decoded in the browser and shown as `blob:` images, so the feed works
  in browsers that do not support MJPEG in `<img>`.
- Video only: no capture, recording, or camera-control path is exposed. Adding
  controls still requires a firmware characteristic and hardware validation.
- The rover telemetry `CAMERA`/`CAM_RES`/`LAST_CAPTURE` fields remain the firmware
  contract for an optional onboard camera; they do not drive this external feed.
