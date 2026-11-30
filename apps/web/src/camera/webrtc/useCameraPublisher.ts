import { useCallback, useEffect, useRef, useState } from "react";

import {
  claimCameraSession,
  openSignalStream,
  sendPublisherSignal,
} from "./signaling";
import type { ClaimedCameraSession, SignalMessage } from "./signaling";

export type CameraFacing = "environment" | "user";
export type PublisherStatus = "idle" | "connecting" | "waiting" | "live" | "error";

export interface UseCameraPublisherResult {
  status: PublisherStatus;
  error?: string;
  stream: MediaStream | null;
  facing: CameraFacing;
  start: (code: string) => Promise<void>;
  flip: () => Promise<void>;
  stop: () => void;
}

function requestMedia(facing: CameraFacing): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    return Promise.reject(
      new Error("This browser cannot capture video. Open the page over HTTPS in Chrome."),
    );
  }
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: { ideal: facing },
      width: { ideal: 1280 },
      height: { ideal: 720 },
    },
  });
}

/**
 * Phone side of the WebRTC camera: claim a pairing code, capture the rear
 * camera, and publish it to the dashboard that owns the session.
 */
export function useCameraPublisher(): UseCameraPublisherResult {
  const [status, setStatus] = useState<PublisherStatus>("idle");
  const [error, setError] = useState<string | undefined>(undefined);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [facing, setFacing] = useState<CameraFacing>("environment");

  const claimRef = useRef<ClaimedCameraSession | null>(null);
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const aliveRef = useRef(false);
  const offeredRef = useRef(false);
  const remoteReadyRef = useRef(false);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const offerTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopTracks = useCallback(() => {
    for (const track of streamRef.current?.getTracks() ?? []) track.stop();
    streamRef.current = null;
    setStream(null);
  }, []);

  const stop = useCallback(() => {
    aliveRef.current = false;
    if (offerTimerRef.current) {
      clearInterval(offerTimerRef.current);
      offerTimerRef.current = null;
    }
    abortRef.current?.abort();
    abortRef.current = null;
    peerRef.current?.close();
    peerRef.current = null;
    claimRef.current = null;
    offeredRef.current = false;
    remoteReadyRef.current = false;
    pendingIceRef.current = [];
    stopTracks();
    setStatus("idle");
    setError(undefined);
  }, [stopTracks]);

  const sendOffer = useCallback(async () => {
    const peer = peerRef.current;
    const claim = claimRef.current;
    if (!peer || !claim || !aliveRef.current) return;
    if (offeredRef.current || peer.signalingState !== "stable") return;

    offeredRef.current = true;
    try {
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      await sendPublisherSignal(claim.sessionId, claim.publisherToken, {
        type: "offer",
        sdp: offer.sdp ?? "",
      });
      // Re-send while we are waiting for the answer, so a lost message or a
      // late-attaching viewer cannot strand the session.
      if (offerTimerRef.current) clearInterval(offerTimerRef.current);
      offerTimerRef.current = setInterval(() => {
        const currentPeer = peerRef.current;
        const currentClaim = claimRef.current;
        if (!aliveRef.current || !currentPeer || !currentClaim) return;
        if (currentPeer.signalingState !== "have-local-offer" || !currentPeer.localDescription?.sdp) {
          if (offerTimerRef.current) {
            clearInterval(offerTimerRef.current);
            offerTimerRef.current = null;
          }
          return;
        }
        void sendPublisherSignal(currentClaim.sessionId, currentClaim.publisherToken, {
          type: "offer",
          sdp: currentPeer.localDescription.sdp,
        }).catch(() => undefined);
      }, 3000);
    } catch (caught) {
      offeredRef.current = false;
      if (!aliveRef.current) return;
      setStatus("error");
      setError(caught instanceof Error ? caught.message : "Could not start the camera stream.");
    }
  }, []);

  const handleSignal = useCallback(
    async (message: SignalMessage) => {
      const peer = peerRef.current;
      const claim = claimRef.current;
      if (!peer || !claim || !aliveRef.current) return;

      try {
        if (message.type === "hello") {
          if (peer.signalingState === "have-local-offer" && peer.localDescription?.sdp) {
            const currentClaim = claimRef.current;
            if (currentClaim) {
              void sendPublisherSignal(currentClaim.sessionId, currentClaim.publisherToken, {
                type: "offer",
                sdp: peer.localDescription.sdp,
              }).catch(() => undefined);
            }
            return;
          }
          await sendOffer();
          return;
        }

        if (message.type === "answer") {
          if (peer.signalingState !== "have-local-offer") return;
          await peer.setRemoteDescription({ type: "answer", sdp: message.sdp });
          remoteReadyRef.current = true;
          if (offerTimerRef.current) {
            clearInterval(offerTimerRef.current);
            offerTimerRef.current = null;
          }
          for (const candidate of pendingIceRef.current) {
            await peer.addIceCandidate(candidate).catch(() => undefined);
          }
          pendingIceRef.current = [];
          setStatus("connecting");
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
          if (offerTimerRef.current) {
            clearInterval(offerTimerRef.current);
            offerTimerRef.current = null;
          }
          peer.close();
          peerRef.current = null;
          offeredRef.current = false;
          remoteReadyRef.current = false;
          pendingIceRef.current = [];
          setStatus("waiting");
        }
      } catch (caught) {
        if (!aliveRef.current) return;
        setStatus("error");
        setError(caught instanceof Error ? caught.message : "Camera negotiation failed.");
      }
    },
    [sendOffer],
  );

  const start = useCallback(
    async (code: string) => {
      stop();
      setStatus("connecting");
      setError(undefined);

      try {
        const claim = await claimCameraSession(code.trim());
        claimRef.current = claim;
        aliveRef.current = true;

        const media = await requestMedia(facing);
        streamRef.current = media;
        setStream(media);

        const peer = new RTCPeerConnection({ iceServers: claim.iceServers });
        peerRef.current = peer;
        for (const track of media.getTracks()) peer.addTrack(track, media);

        peer.onconnectionstatechange = () => {
          if (!aliveRef.current) return;
          if (peer.connectionState === "connected") setStatus("live");
          else if (peer.connectionState === "failed") {
            setStatus("error");
            setError("The dashboard connection failed. Move closer to the same network and retry.");
          }
        };

        peer.onicecandidate = (event) => {
          if (!aliveRef.current || !claimRef.current) return;
          void sendPublisherSignal(claimRef.current.sessionId, claimRef.current.publisherToken, {
            type: "ice",
            candidate: event.candidate ? event.candidate.toJSON() : null,
          }).catch(() => undefined);
        };

        setStatus("waiting");

        const abort = new AbortController();
        abortRef.current = abort;

        void openSignalStream({
          sessionId: claim.sessionId,
          role: "publisher",
          token: claim.publisherToken,
          signal: abort.signal,
          handlers: {
            onPresence: (presence) => {
              if (!aliveRef.current || !presence.viewer) return;
              void sendOffer();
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
      } catch (caught) {
        stopTracks();
        aliveRef.current = false;
        claimRef.current = null;
        setStatus("error");
        setError(caught instanceof Error ? caught.message : "Could not start the camera.");
      }
    },
    [facing, handleSignal, sendOffer, stop, stopTracks],
  );

  const flip = useCallback(async () => {
    const next: CameraFacing = facing === "environment" ? "user" : "environment";
    try {
      const media = await requestMedia(next);
      const sender = peerRef.current
        ?.getSenders()
        .find((candidate) => candidate.track?.kind === "video");

      if (sender) {
        await sender.replaceTrack(media.getVideoTracks()[0] ?? null);
      }

      for (const track of streamRef.current?.getTracks() ?? []) track.stop();
      streamRef.current = media;
      setStream(media);
      setFacing(next);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not switch camera.");
    }
  }, [facing]);

  useEffect(
    () => () => {
      aliveRef.current = false;
      if (offerTimerRef.current) {
        clearInterval(offerTimerRef.current);
        offerTimerRef.current = null;
      }
      abortRef.current?.abort();
      peerRef.current?.close();
      for (const track of streamRef.current?.getTracks() ?? []) track.stop();
    },
    [],
  );

  return { status, error, stream, facing, start, flip, stop };
}
