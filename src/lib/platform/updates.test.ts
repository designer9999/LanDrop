import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppState } from "$lib/state/app-state.svelte";
import { UpdaterState } from "$lib/state/updater-state.svelte";
import { startUpdatePolling } from "../../app/update-poller";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("./bridge", () => ({ invokeCommand: invoke }));
vi.mock("./platform", () => ({ IS_ANDROID: true, IS_MOBILE: true }));
vi.mock("./notifications", () => ({ sendNativeNotification: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("checks Android at launch and daily without opening Android settings on its own", async () => {
  invoke.mockResolvedValueOnce({}).mockResolvedValueOnce({
    version: "2.3.0",
    body: "What changed",
    needsPermission: true,
  });
  const updater = new UpdaterState();
  const stop = startUpdatePolling(updater, new AppState());
  await vi.advanceTimersByTimeAsync(0);
  expect(updater.hasChecked).toBe(true);
  expect(updater.phase).toBe("idle");
  await vi.advanceTimersByTimeAsync(86_400_000);
  expect(invoke.mock.calls).toEqual([
    ["plugin:file-helper|checkUpdate"],
    ["plugin:file-helper|checkUpdate"],
  ]);
  expect(updater.releaseNotes).toBe("What changed");
  expect(updater.permissionRequired).toBe(true);
  invoke.mockResolvedValueOnce({ allowed: true });
  await updater.install();
  expect(invoke.mock.calls.slice(2)).toEqual([
    ["plugin:file-helper|allowUpdates"],
    ["plugin:file-helper|downloadUpdate"],
    ["plugin:file-helper|installUpdate"],
  ]);
  stop();
});

it("waits for the Android foreground and leaves the relaunch to the system", async () => {
  const doc = Object.assign(new EventTarget(), { hidden: true, querySelector: () => null });
  vi.stubGlobal("document", doc);
  invoke.mockResolvedValueOnce({ version: "2.3.0", needsPermission: false });
  const relaunch = vi.fn();
  const updater = new UpdaterState({ relaunch });
  const stop = startUpdatePolling(updater, new AppState());
  await vi.advanceTimersByTimeAsync(30_000);
  expect(invoke).toHaveBeenCalledOnce();
  doc.hidden = false;
  await vi.advanceTimersByTimeAsync(15_000);
  expect(invoke.mock.calls).toEqual([
    ["plugin:file-helper|checkUpdate"],
    ["plugin:file-helper|downloadUpdate"],
    ["plugin:file-helper|installUpdate"],
  ]);
  expect(relaunch).not.toHaveBeenCalled();
  stop();
});
