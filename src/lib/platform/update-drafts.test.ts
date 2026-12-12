import { beforeEach, expect, it, vi } from "vitest";
import { createServices } from "../../app/services";
import { AppState } from "$lib/state/app-state.svelte";
import { restoreUpdateDrafts, saveUpdateDrafts } from "./update-drafts";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../../app/chat-ports", async () => {
  const { fakePorts } = await import("$lib/chat/testing");
  return { platformChatPorts: () => fakePorts().ports };
});
vi.mock("./bridge", () => ({ invokeCommand: invoke }));
vi.mock("./platform", () => ({ IS_ANDROID: true, IS_MOBILE: true, PLATFORM_NAME: "android" }));
vi.mock("$lib/persistence/app-store", () => ({ savePersistedAppState: vi.fn(async () => {}) }));

beforeEach(() => {
  invoke.mockReset();
});

it("keeps Update now available for offline drafts and resumes after Android approval", async () => {
  const { updater, app, history, autosave } = createServices();
  app.devices.ensure("laptop");
  app.drafts.update("laptop", () => ({ text: "unsent", files: [] }));
  history.begin();
  autosave.begin(true);
  expect(updater.blockedReason).toBe("");
  await app.drafts.prepareAttachments(async () => {
    expect(updater.blockedReason).toContain("choosing attachments");
  });
  invoke
    .mockResolvedValueOnce({ version: "3.0.2", needsPermission: true })
    .mockResolvedValueOnce({ allowed: true });
  await updater.check();
  expect(await updater.install()).toBe(true);
  expect(invoke.mock.calls).toEqual([
    ["plugin:file-helper|checkUpdate"],
    ["plugin:file-helper|allowUpdates"],
    ["plugin:file-helper|downloadUpdate"],
    ["plugin:file-helper|saveUpdateDrafts", { json: JSON.stringify(app.drafts.byPeer) }],
    ["plugin:file-helper|installUpdate"],
  ]);
});

it("restores each draft once, including a recording, a capture and text stashed during an edit", async () => {
  const original = new AppState();
  const { drafts } = original;
  await saveUpdateDrafts(drafts);
  expect(invoke).not.toHaveBeenCalled();
  drafts.update("laptop", () => ({ text: "edit", editingId: "gone", stash: "before", files: [] }));
  drafts.update("tablet", () => ({ text: "hello", replyTo: "message", files: [] }));
  drafts.update("empty", () => ({ text: " ", files: [] }));
  const voice = { durationMs: 3124, waveform: "gIA=" };
  drafts.addFile("tablet", "/voice/test.m4a", null, voice);
  drafts.addFiles(null, [
    { path: "/media_history/camera-1/test.jpg", info: null, mediaSource: "capture" },
  ]);
  await saveUpdateDrafts(drafts);
  const backup = invoke.mock.calls[0][1];
  expect(JSON.parse(backup.json)).not.toHaveProperty("empty");

  const app = new AppState();
  app.devices.ensure("laptop");
  app.devices.ensure("tablet");
  app.messages.restore([
    { id: "message", peerId: "tablet", direction: "received", text: "hi", timestamp: "2026-12-12" },
  ]);
  invoke
    .mockResolvedValueOnce(backup)
    .mockResolvedValueOnce({ name: "test.m4a", size_bytes: 17, type: ".m4a" })
    .mockResolvedValueOnce({ name: "test.jpg", size_bytes: 70, type: ".jpg" });
  await restoreUpdateDrafts(app);
  expect(app.drafts.get("laptop")).toEqual({ text: "before", files: [] });
  expect(app.drafts.get("tablet")).toMatchObject({
    text: "hello",
    replyTo: "message",
    files: [{ voice, info: { size_bytes: 17 } }],
  });
  expect(app.drafts.get(null).files[0]).toMatchObject({
    mediaSource: "capture",
    info: { size_bytes: 70 },
  });
  expect(invoke).toHaveBeenLastCalledWith("plugin:file-helper|clearUpdateDrafts", {
    cancelled: false,
  });
  expect(app.activeDeviceId).toBeNull();
});

it("cancels the handoff if a draft changes during the copy", async () => {
  const { drafts } = new AppState();
  drafts.addFile(null, "content://picked", null);
  const saving = saveUpdateDrafts(drafts);
  drafts.addFile(null, "content://another", null);
  await expect(saving).rejects.toThrow("draft changed");
  expect(invoke).toHaveBeenLastCalledWith("plugin:file-helper|clearUpdateDrafts", {
    cancelled: true,
  });
  expect(drafts.unassignedFileCount).toBe(2);
});

it("retains the backup and avoids a partial restore when an attachment is unreadable", async () => {
  const app = new AppState();
  app.devices.ensure("tablet");
  invoke
    .mockResolvedValueOnce({
      json: JSON.stringify({
        tablet: { text: "saved", files: [] },
        "": { text: "", files: [{ path: "/missing" }] },
      }),
    })
    .mockRejectedValueOnce(new Error("unavailable"));
  await expect(restoreUpdateDrafts(app)).rejects.toThrow("attachment unavailable");
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(app.drafts.hasAny).toBe(false);
});
