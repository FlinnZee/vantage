import { describe, expect, it } from "vitest";
import { torChip, type TorStatus } from "./torStatus";

const off: TorStatus = {
  available: true,
  enabled: false,
  state: "off",
  progress: 0,
  phase: null,
  problem: null,
  error: null,
  proxy: null,
  routing: false,
  upstream: null,
  version: null,
};

describe("the title bar's Tor chip", () => {
  it("stays out of the way while Tor is off or not part of the engine", () => {
    expect(torChip(off, null)).toBeNull();
    expect(torChip(null, null)).toBeNull();
    // failed but switched off: nothing is paused, so nothing to say
    expect(torChip({ ...off, state: "failed", error: "Tor stopped." }, null)).toBeNull();
  });

  it("shows progress while Tor connects, also before the engine has answered the switch", () => {
    expect(torChip({ ...off, enabled: true, state: "starting", progress: 45 }, null)).toMatchObject({ joint: "running", text: "Tor 45%" });
    expect(torChip(off, "on")).toMatchObject({ joint: "running", text: "Tor 0%" });
  });

  it("says whether lookups go through Tor once it is connected", () => {
    const running = { ...off, enabled: true, state: "running" as const, progress: 100, proxy: "socks5h://127.0.0.1:41234" };
    expect(torChip({ ...running, routing: true }, null)).toMatchObject({ joint: "done", text: "Tor" });
    expect(torChip({ ...running, routing: false }, null)).toMatchObject({ joint: "skipped", text: "Tor not in use" });
  });

  it("flags a failure that keeps lookups paused, and a stop in progress", () => {
    expect(torChip({ ...off, enabled: true, state: "failed", error: "Tor stopped.", holding: true }, null)).toMatchObject({
      joint: "error",
      text: "Tor failed",
      tip: expect.stringContaining("lookups are paused"),
    });
    // the proxy was changed by hand meanwhile: lookups go out through it, so nothing is paused
    const own = torChip({ ...off, enabled: true, state: "failed", error: "Tor stopped.", holding: false }, null);
    expect(own).toMatchObject({ joint: "error", text: "Tor failed" });
    expect(own?.tip).not.toMatch(/paused|connects/);
    expect(torChip({ ...off, enabled: true, state: "running", routing: true }, "off")).toMatchObject({ text: "Stopping Tor" });
  });
});
