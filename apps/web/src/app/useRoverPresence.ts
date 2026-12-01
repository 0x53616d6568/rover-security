import { useEffect, useState } from "react";

import type { LinkStates } from "../ble/types";

export interface RoverPresence extends LinkStates {
  known: boolean;
}

const UNKNOWN: RoverPresence = {
  telemetry: false,
  command: false,
  rover: undefined,
  known: false,
};

/**
 * Subscribe to backend link/presence state independently of the command
 * transport session. Presence reflects rover LWT and telemetry freshness.
 */
export function useRoverPresence(enabled = true) {
  const [presence, setPresence] = useState<RoverPresence>(UNKNOWN);

  useEffect(() => {
    if (!enabled || typeof EventSource === "undefined") {
      setPresence(UNKNOWN);
      return;
    }

    const source = new EventSource("/api/link/stream?presence=1", {
      withCredentials: true,
    });

    const onLinks = (event: MessageEvent) => {
      try {
        const links = JSON.parse(String(event.data ?? "{}")) as LinkStates;
        setPresence({
          telemetry: Boolean(links.telemetry),
          command: Boolean(links.command),
          rover: typeof links.rover === "boolean" ? links.rover : undefined,
          known: true,
        });
      } catch {
        // Ignore malformed presence events.
      }
    };

    source.addEventListener("links", onLinks as EventListener);
    source.onerror = () => {
      setPresence((previous) => ({ ...previous, known: false }));
    };

    return () => {
      source.removeEventListener("links", onLinks as EventListener);
      source.close();
    };
  }, [enabled]);

  return presence;
}