import { describe, expect, it } from "vitest";
import { AppState } from "$lib/state/app-state.svelte";
import type { MessageEntry, PersistedAppState } from "$lib/state/model";
import { exportAppState, hydrateAppState } from "./snapshot";

const laptop = { id: "laptop", alias: "Laptop", device_type: "desktop", ip: "192.168.1.10" };

describe("exportAppState", () => {
  it("saves devices without anything that is only true for this session", () => {
    const app = new AppState();
    app.upsertDevice({ ...laptop, network: "lan", lan_ip: laptop.ip });
    app.devices.setPeerFolders({ laptop: "D:\\Laptop" });
    app.settings.updateReceiveOption("outFolder", "D:\\Downloads");

    const saved = exportAppState(app);

    expect(saved.devices).toEqual([
      expect.objectContaining({ id: "laptop", alias: "Laptop", online: false, ip: "" }),
    ]);
    expect(saved.devices[0].outFolder).toBeUndefined();
    expect(saved.devices[0].lanIp).toBeUndefined();
    // The open conversation and the receive folders are not the frontend's to save.
    expect(saved.activeDeviceId).toBeNull();
    expect(saved.receiveOptions).toEqual({});
  });

  it("saves read markers and preferences, and no messages: the history database has those", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.messages.receiveText({ peerId: "laptop", text: "hi", id: "m1" });
    app.markRead("laptop");
    app.settings.setNotifications(false);
    app.settings.updateHotkeys({ quickSend: "F9", enabled: true });

    const saved = exportAppState(app);

    expect(saved).not.toHaveProperty("messages");
    expect(saved.lastReadAt).toEqual({ laptop: app.messages.get("m1")?.timestamp });
    expect(saved).toMatchObject({
      version: 3,
      notificationsEnabled: false,
      popOnReceive: false,
      hotkeys: { quickSend: "F9", enabled: true },
    });
  });

  it("never reads the messages, so the autosave that follows it ignores them", () => {
    const app = new AppState();
    Object.defineProperty(app.messages, "all", {
      get: () => {
        throw new Error("the snapshot read the message list");
      },
    });
    expect(() => exportAppState(app)).not.toThrow();
  });
});

describe("hydrateAppState", () => {
  const snapshot: PersistedAppState = {
    version: 3,
    devices: [],
    activeDeviceId: "laptop",
    notificationsEnabled: false,
    popOnReceive: true,
    receiveOptions: { outFolder: "D:\\Stale", sortByDate: true },
    hotkeys: { quickSend: "F9", enabled: true },
  };

  it("defaults older installations to automatic updates and remembers opting out", () => {
    const app = new AppState();
    hydrateAppState(app, snapshot, []);
    expect(app.settings.autoUpdate).toBe(true);
    app.settings.autoUpdate = false;
    const restored = new AppState();
    hydrateAppState(restored, exportAppState(app), []);
    expect(restored.settings.autoUpdate).toBe(false);
  });

  it("takes the preferences but not the receive options, which Rust owns", () => {
    const app = new AppState();
    hydrateAppState(app, snapshot, []);
    expect(app.settings.notificationsEnabled).toBe(false);
    expect(app.settings.popOnReceive).toBe(true);
    expect(app.settings.hotkeys).toEqual({ quickSend: "F9", enabled: true });
    expect(app.settings.receiveOptions).toEqual({});
  });

  it("takes the stored messages, and gives each conversation a device", () => {
    const app = new AppState();
    const messages: MessageEntry[] = [
      { id: "m1", peerId: "ghost", direction: "received", text: "hi", timestamp: "2026-01-01" },
    ];

    hydrateAppState(app, snapshot, messages);

    expect(app.messages.all).toBe(messages);
    expect(app.devices.all).toEqual([expect.objectContaining({ id: "ghost", online: false })]);
    // A saved conversation does not establish current availability.
    expect(app.activeDeviceId).toBeNull();
  });

  it("starts from the defaults when there is no snapshot, with the stored messages read", () => {
    const app = new AppState();
    const messages: MessageEntry[] = [
      { id: "m1", peerId: "laptop", direction: "received", text: "hi", timestamp: "2026-01-01" },
    ];
    hydrateAppState(app, null, messages);
    expect(app.settings.notificationsEnabled).toBe(true);
    expect(app.devices.all.map((device) => device.id)).toEqual(["laptop"]);
    expect(app.totalUnread).toBe(0);
  });

  it("uses nothing of a snapshot of another version, its messages included", () => {
    const app = new AppState();
    const older = {
      ...snapshot,
      version: 2,
      devices: [{ id: "laptop", alias: "Laptop", device_type: "desktop", ip: "" }],
      messages: [
        { id: "m1", peerId: "laptop", direction: "received", text: "hi", timestamp: "2026-01-01" },
      ],
      lastReadAt: { laptop: "2026-01-01" },
    } as unknown as PersistedAppState;
    hydrateAppState(app, older, []);
    expect(app.devices.all).toEqual([]);
    expect(app.messages.all).toEqual([]);
    expect(app.settings.notificationsEnabled).toBe(true);
    expect(app.settings.popOnReceive).toBe(false);
    expect(app.settings.hotkeys).toEqual({ quickSend: "F3", enabled: false });
    expect(app.readMarkers.lastReadAt).toEqual({});
  });

  it("does not report restored attachments as released", () => {
    const app = new AppState();
    const released: string[][] = [];
    app.messages.onFilesUnreferenced = (paths) => released.push(paths);
    app.upsertDevice(laptop);
    app.messages.add({
      peerId: "laptop",
      direction: "sent",
      text: "",
      attachments: [{ name: "a.jpg", path: "/history/a.jpg", type: "image" }],
    });
    hydrateAppState(app, exportAppState(app), app.messages.all);
    expect(released).toEqual([]);
  });
});
