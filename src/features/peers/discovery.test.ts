import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppState } from "$lib/state/app-state.svelte";
import { describeDiscoveryFailure, rescanDevices } from "./discovery";

const lan = vi.hoisted(() => ({ refreshLanDiscovery: vi.fn() }));
vi.mock("$lib/platform/lan", () => lan);

const PORT_IN_USE =
  "Cannot listen on TCP port 29171 after 5 attempts: Only one usage of each socket address " +
  "(protocol/network address/port) is normally permitted. (os error 10048)";

describe("describeDiscoveryFailure", () => {
  it("names a port that another app holds, and how to get it back", () => {
    const text = describeDiscoveryFailure(PORT_IN_USE);
    expect(text).toContain("Port 29171 is in use");
    expect(text).toContain("try again");
    expect(
      describeDiscoveryFailure(new Error("Address already in use (os error 98) on port 5353")),
    ).toContain("Port 5353 is in use");
  });

  it("passes any other reason on, with the way to retry", () => {
    expect(describeDiscoveryFailure("network unreachable")).toBe(
      "Discovery is off: network unreachable. Try again, or check the debug log in Settings.",
    );
  });
});

describe("rescanDevices", () => {
  beforeEach(() => {
    lan.refreshLanDiscovery.mockReset();
  });

  it("clears the problem once discovery runs again", async () => {
    const app = new AppState();
    app.devices.discoveryError = describeDiscoveryFailure(PORT_IN_USE);
    lan.refreshLanDiscovery.mockResolvedValue(undefined);
    await expect(rescanDevices(app)).resolves.toBe(true);
    expect(app.devices.discoveryError).toBe("");
  });

  it("says why when it still cannot run, and logs the full error", async () => {
    const app = new AppState();
    lan.refreshLanDiscovery.mockRejectedValue(PORT_IN_USE);
    await expect(rescanDevices(app)).resolves.toBe(false);
    expect(app.devices.discoveryError).toContain("Port 29171 is in use");
    expect(app.logs.entries.at(-1)).toMatchObject({
      level: "error",
      text: `Discovery could not start: ${PORT_IN_USE}`,
    });
  });
});
