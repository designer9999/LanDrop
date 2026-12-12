import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppState } from "$lib/state/app-state.svelte";
import { UpdaterState } from "$lib/state/updater-state.svelte";
import type { UpdateResource } from "$lib/platform/updates";
import { startUpdatePolling } from "./update-poller";

vi.mock("$lib/platform/notifications", () => ({ sendNativeNotification: vi.fn() }));

const DAY = 24 * 60 * 60 * 1000;
const settle = () => vi.advanceTimersByTimeAsync(0);

function setup({ automatic = true, available = true, permission = false } = {}) {
  const app = new AppState();
  app.settings.autoUpdate = automatic;
  const requestPermission = vi.fn(async () => false);
  const release = {
    version: "2.3.0",
    body: "",
    download: vi.fn(async () => {}),
    install: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    requestPermission: permission ? requestPermission : undefined,
  };
  const check = vi.fn<() => Promise<UpdateResource | null>>(async () =>
    available ? release : null,
  );
  const relaunch = vi.fn(async () => {});
  const prepareToExit = vi.fn(async () => {});
  const blockedReason = vi.fn(() => "");
  const updater = new UpdaterState({ check, relaunch, prepareToExit, blockedReason });
  const announce = vi.fn(async () => {});
  const stop = startUpdatePolling(updater, app, announce);
  return {
    app,
    updater,
    check,
    release,
    announce,
    stop,
    relaunch,
    prepareToExit,
    blockedReason,
    requestPermission,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("scheduled updates", () => {
  it("checks immediately on each launch, then once every 24 hours", async () => {
    const { check, stop } = setup({ available: false });
    await settle();
    expect(check).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(DAY - 1);
    expect(check).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledTimes(2);
    stop();
    const next = setup({ available: false });
    await settle();
    expect(next.check).toHaveBeenCalledOnce();
    next.stop();
  });

  it("coalesces missed days and duplicate wake events without drifting", async () => {
    const { check, stop } = setup({ available: false });
    await settle();
    vi.setSystemTime(Date.now() + 3 * DAY);
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(check).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(DAY);
    expect(check).toHaveBeenCalledTimes(3);
    stop();
    await vi.advanceTimersByTimeAsync(DAY);
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(check).toHaveBeenCalledTimes(3);
  });

  it("recovers a failed launch check once on reconnect and keeps the daily deadline", async () => {
    const { check, stop } = setup({ available: false });
    check.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline"));
    await vi.advanceTimersByTimeAsync(1000);
    window.dispatchEvent(new Event("online"));
    await settle();
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(check).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(DAY - 1000);
    expect(check).toHaveBeenCalledTimes(3);
    stop();
  });

  it("downloads, saves, installs and reopens even if notifications are off", async () => {
    const { app, release, prepareToExit, relaunch, announce, stop } = setup();
    app.settings.setNotifications(false);
    await settle();
    expect(release.download).toHaveBeenCalledOnce();
    expect(prepareToExit).toHaveBeenCalledBefore(release.install);
    expect(release.install).toHaveBeenCalledExactlyOnceWith({ restartAfterInstall: true });
    expect(relaunch).toHaveBeenCalledOnce();
    expect(announce).not.toHaveBeenCalled();
    stop();
  });

  it("defers locally while busy and resumes once without another check", async () => {
    const { check, release, blockedReason, relaunch, stop } = setup();
    blockedReason.mockReturnValue("Recording a voice message");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(release.download).not.toHaveBeenCalled();
    blockedReason.mockReturnValue("");
    window.dispatchEvent(new Event("pointerdown"));
    await vi.advanceTimersByTimeAsync(14_999);
    expect(release.download).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledOnce();
    expect(relaunch).toHaveBeenCalledOnce();
    stop();
  });

  it("keeps the verified download when a draft appears during the final save", async () => {
    const { updater, release, blockedReason, prepareToExit, stop } = setup();
    prepareToExit.mockImplementationOnce(async () => {
      blockedReason.mockReturnValue("Draft");
    });
    await settle();
    expect(updater.phase).toBe("downloaded");
    expect(release.install).not.toHaveBeenCalled();
    blockedReason.mockReturnValue("");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(release.download).toHaveBeenCalledOnce();
    expect(release.install).toHaveBeenCalledOnce();
    stop();
  });

  it("honors opting out during download and never starts a new one on retry", async () => {
    const { app, updater, release, stop } = setup();
    release.download.mockImplementationOnce(async () => {
      app.settings.autoUpdate = false;
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(release.install).not.toHaveBeenCalled();
    expect(updater.phase).toBe("downloaded");
    await updater.install();
    expect(release.download).toHaveBeenCalledOnce();
    expect(release.install).toHaveBeenCalledOnce();
    stop();
  });

  it("leaves manual mode in control, announcing a given release once per session", async () => {
    const { announce, updater, release, stop } = setup({ automatic: false });
    await vi.advanceTimersByTimeAsync(DAY);
    expect(updater.phase).toBe("available");
    expect(announce).toHaveBeenCalledExactlyOnceWith(
      "LanDrop 2.3.0 is available",
      "View the update and choose when to install it.",
      { kind: "updates" },
    );
    expect(release.download).not.toHaveBeenCalled();
    stop();
  });

  it("opens Android approval only on an explicit action, and respects denial", async () => {
    const { updater, release, requestPermission, stop } = setup({ permission: true });
    await settle();
    expect(requestPermission).not.toHaveBeenCalled();
    expect(updater.permissionRequired).toBe(true);
    await updater.install();
    expect(release.download).not.toHaveBeenCalled();
    requestPermission.mockResolvedValue(true);
    await updater.install();
    expect(release.install).toHaveBeenCalledOnce();
    stop();
  });

  it("isolates a notification error and retries it on the next check", async () => {
    const { app, announce, stop } = setup({ automatic: false });
    announce.mockRejectedValueOnce(new Error("no notification service"));
    await settle();
    expect(app.logs.entries.at(-1)).toMatchObject({ level: "warn" });
    await vi.advanceTimersByTimeAsync(DAY);
    expect(announce).toHaveBeenCalledTimes(2);
    stop();
  });

  it("never hammers a failing feed or invalid download and recovers next day", async () => {
    const { check, updater, release, stop } = setup();
    check.mockRejectedValueOnce(new Error("offline"));
    release.download.mockRejectedValueOnce(new Error("signature invalid"));
    await vi.advanceTimersByTimeAsync(DAY - 1);
    expect(updater.errorPhase).toBe("check");
    await vi.advanceTimersByTimeAsync(DAY);
    expect(updater.errorPhase).toBe("install");
    expect(release.install).not.toHaveBeenCalled();
    expect(check).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(release.install).toHaveBeenCalledOnce();
    stop();
  });

  it("cancels a pending installation on disposal", async () => {
    const { check, release, blockedReason, stop } = setup();
    blockedReason.mockReturnValue("Transfer");
    await settle();
    stop();
    blockedReason.mockReturnValue("");
    await vi.advanceTimersByTimeAsync(DAY);
    expect(check).toHaveBeenCalledOnce();
    expect(release.download).not.toHaveBeenCalled();
    expect(release.close).toHaveBeenCalledOnce();
  });
});
