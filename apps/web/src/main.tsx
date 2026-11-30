import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/base.css";
import "leaflet/dist/leaflet.css";
import App from "./App";
import { CameraSessionProvider } from "./camera/webrtc";

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CameraSessionProvider>
      <App />
    </CameraSessionProvider>
  </StrictMode>,
);
