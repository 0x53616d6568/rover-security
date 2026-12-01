import { config } from "../config.mjs";

/** Conservative headers for a JSON API that is proxied by the web app. */
export function securityHeaders(req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  // API responses are JSON (or MJPEG/SSE), never documents. Deny everything
  // so a future HTML response cannot load scripts, frames, or form targets.
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  );
  res.setHeader("Cache-Control", "no-store");

  // Only needed when the browser talks to the API directly. With the Vercel
  // /api proxy the browser sees a same-origin request and no CORS is required.
  const origin = req.headers.origin;
  if (origin && config.corsOrigins.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Vary", "Origin");
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "content-type, x-camera-token");
      return res.sendStatus(204);
    }
  }

  next();
}
