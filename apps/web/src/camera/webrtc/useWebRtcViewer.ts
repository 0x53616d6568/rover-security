import { useCallback, useEffect, useRef, useState } from "react";

import {
  createCameraSession,
  endCameraSession,
  openSignalStream,
  sendViewerSignal,
} from "./signaling";
import type { CameraSessionInfo, SignalMessage } from "./signaling";

export type WebRtcViewerStatus = "idle" | "waiting" | "connecting" | "live" | "error";

export interface UseWebRtcViewerResult {
  status: WebRtcViewerStatus;
  error?: string;
  session: CameraSessionInfo | null;
  stream: MediaStream | null;
  start: () => Promise<void>;
  stop: () => void;
}

/**
 * Dashboard side of the WebRTC camera: create a pairing session, wait for the
 * phone to claim it, then answer the offer it sends and render the media.
 */
export function useWebRtcViewer(): UseWebRtcViewerResult {
  const [status, setStatus] = useState<WebRtcViewerStatus>("idle");
  const [error, setError] = useState<string | undefined>(undefined);
  const [session, setSession] = useState<CameraSessionInfo | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);

  const sessionRef = useRef<CameraSessionInfo | null>(null);
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const aliveRef = useRef(false);
  const remoteReadyRef = useRef(false);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);

  const resetPeer = useCallback(() => {
    peerRef.current?.close();
    peerRef.current = null;
    remoteReadyRef.current = false;
    pendingIceRef.current = [];
    setStream(null);
  }, []);

  const stop = useCallback(() => {
    aliveRef.current = false;
    abortRef.current?.abort();
    abortRef.current = null;
    resetPeer();

    const current = sessionRef.current;
    sessionRef.current = null;
    setSession(null);
    setStatus("idle");
    setError(undefined);
    if (current) void endCameraSession(current.id).catch(() => undefined);
  }, [resetPeer]);

  const handleSignal = useCallback(
    async (message: SignalMessage) => {
      const peer = peerRef.current;
      const active = sessionRef.current;
      if (!peer || !active || !aliveRef.current) return;

      try {
        if (message.type === "offer") {
          // Ignore a duplicate offer that arrives mid-negotiation.
          if (peer.signalingState !== "stable") return;
          await peer.setRemoteDescription({ type: "offer", sdp: message.sdp });
          remoteReadyRef.current = true;

          for (const candidate of pendingIceRef.current) {
            await peer.addIceCandidate(candidate).catch(() => undefined);
          }
          pendingIceRef.current = [];

          const answer = await peer.createAnswer();
          await peer.setLocalDescription(answer);
          setStatus("connecting");
          await sendViewerSignal(active.id, { type: "answer", sdp: answer.sdp ?? "" });
          return;
        }

        if (message.type === "ice") {
          if (!remoteReadyRef.current) {
            if (message.candidate) pendingIceRef.current.push(message.candidate);
            return;
          }
          await peer.addIceCandidate(message.candidate).catch(() => undefined);
          return;
        }

        if (message.type === "bye") {
          resetPeer();
          setStatus("waiting");
        }
      } catch (caught) {
        if (!aliveRef.current) return;
        setStatus("error");
        setError(caught instanceof Error ? caught.message : "Camera negotiation failed.");
      }
    },
    [resetPeer],
  );

  const start = useCallback(async () => {
    stop();
    setStatus("waiting");
    setError(undefined);

    let created;
    try {
      created = await createCameraSession();
    } catch (caught) {
      setStatus("error");
      setError(caught instanceof Error ? caught.message : "Could not start a camera session.");
      return;
    }

    sessionRef.current = created.session;
    setSession(created.session);
    aliveRef.current = true;

    const peer = new RTCPeerConnection({ iceServers: created.iceServers });
    peerRef.current = peer;

    peer.ontrack = (event) => {
      // Most browsers attach the track to a stream; fall back to a stream built
      // from the track so the video element always has something to render.
      const media = event.streams[0] ?? (event.track ? new MediaStream([event.track]) : null);
      if (!media) return;
      setStream(media);
      setStatus("live");

      // If the phone stops sending, drop the frozen frame and go back to waiting.
      event.track?.addEventListener?.("ended", () => {
        if (!aliveRef.current) return;
        setStream(null);
        setStatus("waiting");
      });
    };

    peer.onconnectionstatechange = () => {
      if (!aliveRef.current) return;
      if (peer.connectionState === "connected") setStatus("live");
      else if (peer.connectionState === "failed") {
        setStatus("error");
        setError("The camera connection failed. Check the network and try again.");
      }
    };

    peer.onicecandidate = (event) => {
      if (!aliveRef.current || !sessionRef.current) return;
      void sendViewerSignal(sessionRef.current.id, {
        type: "ice",
        candidate: event.candidate ? event.candidate.toJSON() : null,
      }).catch(() => undefined);
    };

    const abort = new AbortController();
    abortRef.current = abort;

    void openSignalStream({
      sessionId: created.session.id,
      role: "viewer",
      signal: abort.signal,
      handlers: {
        onPresence: (presence) => {
          if (!aliveRef.current || !presence.publisher) return;
          // The phone is here: ask it to send an offer.
          if (peerRef.current && peerRef.current.remoteDescription === null) {
            void sendViewerSignal(created.session.id, { type: "hello" }).catch(() => undefined);
          }
        },
        onSignal: (message) => {
          void handleSignal(message);
        },
      },
    }).catch((caught) => {
      if (!aliveRef.current) return;
      setStatus("error");
      setError(caught instanceof Error ? caught.message : "Camera signaling stream failed.");
    });
  }, [handleSignal, stop]);

  useEffect(
    () => () => {
      aliveRef.current = false;
      abortRef.current?.abort();
      peerRef.current?.close();
      const current = sessionRef.current;
      if (current) void endCameraSession(current.id).catch(() => undefined);
    },
    [],
  );

  return { status, error, session, stream, start, stop };
}
