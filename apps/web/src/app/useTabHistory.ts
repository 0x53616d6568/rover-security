import { useCallback, useEffect, useState } from "react";

type TabHistoryEntry = {
  roverxTab?: unknown;
  roverxPreviousTab?: unknown;
};

function historyEntry(value: unknown): TabHistoryEntry {
  return value !== null && typeof value === "object" ? value as TabHistoryEntry : {};
}

export function useTabHistory<T extends string>(
  initialTab: T,
  isTab: (value: string) => value is T,
) {
  const [tab, setTab] = useState<T>(() => {
    const savedTab = historyEntry(window.history.state).roverxTab;
    return typeof savedTab === "string" && isTab(savedTab) ? savedTab : initialTab;
  });

  useEffect(() => {
    const currentEntry = historyEntry(window.history.state);
    if (typeof currentEntry.roverxTab !== "string" || !isTab(currentEntry.roverxTab)) {
      window.history.replaceState(
        { ...currentEntry, roverxTab: tab },
        "",
        window.location.href,
      );
    }

    const onPopState = (event: PopStateEvent) => {
      const previousTab = historyEntry(event.state).roverxTab;
      setTab(typeof previousTab === "string" && isTab(previousTab) ? previousTab : initialTab);
    };

    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [initialTab, isTab, tab]);

  const navigate = useCallback(
    (nextTab: string) => {
      if (!isTab(nextTab) || nextTab === tab) return;

      const currentEntry = historyEntry(window.history.state);
      window.history.pushState(
        { ...currentEntry, roverxTab: nextTab, roverxPreviousTab: tab },
        "",
        window.location.href,
      );
      setTab(nextTab);
    },
    [isTab, tab],
  );

  const back = useCallback(
    (fallbackTab: T) => {
      const previousTab = historyEntry(window.history.state).roverxPreviousTab;
      if (typeof previousTab === "string" && isTab(previousTab)) {
        window.history.back();
      } else {
        navigate(fallbackTab);
      }
    },
    [isTab, navigate],
  );

  return { tab, navigate, back };
}
