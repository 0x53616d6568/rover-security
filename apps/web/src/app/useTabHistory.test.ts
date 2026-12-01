import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useTabHistory } from "./useTabHistory";

type TestTab = "welcome" | "fleet" | "control";

function isTestTab(value: string): value is TestTab {
  return value === "welcome" || value === "fleet" || value === "control";
}

describe("useTabHistory", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("stores in-app tab navigation and restores the previous tab on browser back", () => {
    const { result } = renderHook(() => useTabHistory<TestTab>("welcome", isTestTab));

    act(() => result.current.navigate("fleet"));
    act(() => result.current.navigate("control"));
    expect(result.current.tab).toBe("control");
    expect(window.history.state).toMatchObject({
      roverxTab: "control",
      roverxPreviousTab: "fleet",
    });

    const back = vi.spyOn(window.history, "back").mockImplementation(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: { roverxTab: "fleet" } }));
    });
    act(() => result.current.back("welcome"));

    expect(back).toHaveBeenCalledOnce();
    expect(result.current.tab).toBe("fleet");
  });

  it("uses an in-app fallback when no earlier dashboard tab exists", () => {
    const { result } = renderHook(() => useTabHistory<TestTab>("welcome", isTestTab));

    act(() => result.current.back("fleet"));

    expect(result.current.tab).toBe("fleet");
    expect(window.history.state).toMatchObject({ roverxTab: "fleet" });
  });
});
