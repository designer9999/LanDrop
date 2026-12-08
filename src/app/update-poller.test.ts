import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppState } from "$lib/state/app-state.svelte";
import { UpdaterState } from "$lib/state/updater-state.svelte";

vi.mock("$lib/platform/notifications", () => ({ sendNativeNotification: vi.fn() }));

function release(version: string) {
  return { version, body: "", download: vi.fn(), install: vi.fn(), close: vi.fn(async () => {}) };
}

async function setup(userAgent = "Windows") {
  vi.stubGlobal("navigator", { userAgent });
  vi.resetModules();
  const { startUpdatePolling } = await import("./update-poller");
  const app = new AppState();
  const check = vi.fn(async () => release("2.1.0") as ReturnType<typeof release> | null);
  const updater = new UpdaterState({ check, relaunch: vi.fn() });
  const announce = vi.fn(async () => {});
  const stop = startUpdatePolling(updater, app, announce);
  return { app, updater, check, announce, stop };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const SIX_HOURS = 6 * 60 * 60 * 1000;

describe("quiet update checks", () => {
  it("checks shortly after startup, not at once, and then every six hours", async () => {
    const { check, stop } = await setup();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(check).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(SIX_HOURS);
    expect(check).toHaveBeenCalledTimes(2);
    stop();
  });

  it("announces a new version once, however often it is found again", async () => {
    const { announce, updater, stop } = await setup();
    await vi.advanceTimersByTimeAsync(30_000 + SIX_HOURS);
    expect(updater.phase).toBe("available");
    expect(announce).toHaveBeenCalledExactlyOnceWith(
      "LanDrop 2.1.0 is available",
      "View the update and choose when to install it.",
      { kind: "updates" },
    );
    stop();
  });

  it("says nothing when notifications are off, or when there is no update", async () => {
    const quiet = await setup();
    quiet.app.settings.setNotifications(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(quiet.announce).not.toHaveBeenCalled();
    quiet.stop();

    const current = await setup();
    current.check.mockResolvedValue(null);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(current.announce).not.toHaveBeenCalled();
    current.stop();
  });

  it("tries the announcement again next time when the system refused it", async () => {
    const { app, announce, stop } = await setup();
    announce.mockRejectedValueOnce(new Error("no notification service"));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(app.logs.entries.at(-1)).toMatchObject({ level: "warn" });
    await vi.advanceTimersByTimeAsync(SIX_HOURS);
    expect(announce).toHaveBeenCalledTimes(2);
    stop();
  });

  it("stops checking when stopped", async () => {
    const { check, stop } = await setup();
    stop();
    await vi.advanceTimersByTimeAsync(30_000 + SIX_HOURS);
    expect(check).not.toHaveBeenCalled();
  });

  it("never checks on mobile, where updates are a download from the release page", async () => {
    const { check, stop } = await setup("Android");
    await vi.advanceTimersByTimeAsync(30_000 + SIX_HOURS);
    expect(check).not.toHaveBeenCalled();
    stop();
  });
});
