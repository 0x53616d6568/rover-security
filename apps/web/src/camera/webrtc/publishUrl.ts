/**
 * Where the phone should open to publish its camera. Vite serves the extra
 * entry as `/publish.html` in development; Vercel rewrites `/publish` to it.
 */
export function cameraPublishUrl(): string {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const path = import.meta.env.DEV ? "/publish.html" : "/publish";
  return `${origin}${path}`;
}
