import { createContext, useContext } from "react";
import type { ReactNode } from "react";

import { useWebRtcViewer } from "./useWebRtcViewer";
import type { UseWebRtcViewerResult } from "./useWebRtcViewer";

const CameraSessionContext = createContext<UseWebRtcViewerResult | null>(null);

/**
 * One WebRTC camera session for the whole console.
 *
 * The session lives above the tab switch so pairing survives navigation: start
 * it on the Camera tab, then keep watching it in the cockpit or the classic
 * control panel without tearing the peer connection down.
 */
export function CameraSessionProvider({ children }: { children: ReactNode }) {
  const viewer = useWebRtcViewer();
  return <CameraSessionContext.Provider value={viewer}>{children}</CameraSessionContext.Provider>;
}

export function useCameraSession(): UseWebRtcViewerResult {
  const session = useContext(CameraSessionContext);
  if (!session) {
    throw new Error("useCameraSession must be used inside CameraSessionProvider.");
  }
  return session;
}
