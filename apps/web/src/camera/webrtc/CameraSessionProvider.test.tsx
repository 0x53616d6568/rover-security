import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CameraSessionProvider, useCameraSession } from "./CameraSessionProvider";
import { CameraVideo } from "./CameraVideo";

function Probe() {
  const { status, stream } = useCameraSession();
  return <span data-testid="probe">{`${status}:${stream ? "stream" : "no-stream"}`}</span>;
}

describe("CameraSessionProvider", () => {
  it("shares one idle session with every descendant", () => {
    render(
      <CameraSessionProvider>
        <Probe />
        <Probe />
      </CameraSessionProvider>,
    );

    const probes = screen.getAllByTestId("probe");
    expect(probes).toHaveLength(2);
    expect(probes[0]?.textContent).toBe("idle:no-stream");
    expect(probes[1]?.textContent).toBe("idle:no-stream");
  });

  it("refuses to read a session outside the provider", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => render(<Probe />)).toThrow(/CameraSessionProvider/);
    error.mockRestore();
  });
});

describe("CameraVideo", () => {
  beforeEach(() => {
    // jsdom does not implement media playback; resolve it so the effect is quiet.
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  });

  it("attaches the stream to a muted, inline video element", () => {
    const stream = { id: "camera-stream" } as unknown as MediaStream;
    const { container, rerender } = render(<CameraVideo stream={stream} className="h-full" />);

    const video = container.querySelector("video")!;
    expect(video.srcObject).toBe(stream);
    expect(video.muted).toBe(true);
    expect(video.className).toBe("h-full");

    rerender(<CameraVideo stream={null} className="h-full" />);
    expect(video.srcObject).toBeNull();
  });
});
