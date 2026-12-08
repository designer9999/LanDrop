import { describe, expect, it } from "vitest";
import { AppState } from "$lib/state/app-state.svelte";
import type { PersistedAppState } from "$lib/state/model";
import {
  clearLegacyState,
  exportAppState,
  hydrateAppState,
  isOlderSnapshot,
  loadLegacyState,
  snapshotMessages,
} from "./snapshot";

/** A stand-in for localStorage holding the given keys. */
function storage(entries: Record<string, string>) {
  const items = new Map(Object.entries(entries));
  return {
    getItem: (key: string) => items.get(key) ?? null,
    removeItem: (key: string) => void items.delete(key),
    keys: () => [...items.keys()],
  };
}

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
    const messages = snapshotMessages({
      ...snapshot,
      messages: [
        { id: "m1", peerId: "ghost", direction: "received", text: "hi", timestamp: "2026-01-01" },
      ],
    });

    hydrateAppState(app, snapshot, messages);

    expect(app.messages.all).toBe(messages);
    expect(app.devices.all).toEqual([expect.objectContaining({ id: "ghost", online: false })]);
    // A saved conversation does not establish current availability.
    expect(app.activeDeviceId).toBeNull();
  });

  it("starts from the defaults when there is no snapshot, with the stored messages read", () => {
    const app = new AppState();
    const messages = snapshotMessages({
      ...snapshot,
      messages: [
        { id: "m1", peerId: "laptop", direction: "received", text: "hi", timestamp: "2026-01-01" },
      ],
    });
    hydrateAppState(app, null, messages);
    expect(app.settings.notificationsEnabled).toBe(true);
    expect(app.devices.all.map((device) => device.id)).toEqual(["laptop"]);
    expect(app.totalUnread).toBe(0);
  });

  it("fills in defaults a snapshot from an older version does not have", () => {
    const app = new AppState();
    hydrateAppState(app, { version: 1, devices: [] } as unknown as PersistedAppState, []);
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

describe("a snapshot from before version 3", () => {
  const older = (messages: unknown): PersistedAppState =>
    ({ version: 2, devices: [], messages }) as unknown as PersistedAppState;

  it("still holds messages, of which only the valid ones are taken", () => {
    const messages = snapshotMessages(
      older([
        { id: "m1", peerId: "ghost", direction: "received", text: "hi", timestamp: "2026-01-01" },
        { id: "m2", direction: "received", text: "no peer" },
        "not a message",
      ]),
    );
    expect(messages.map((message) => message.id)).toEqual(["m1"]);
    expect(snapshotMessages(older(undefined))).toEqual([]);
  });

  it("is older than the format written now, and so is one without a version", () => {
    expect(isOlderSnapshot(older([]))).toBe(true);
    expect(isOlderSnapshot({ devices: [] } as unknown as PersistedAppState)).toBe(true);
    expect(isOlderSnapshot(exportAppState(new AppState()))).toBe(false);
  });
});

describe("state left behind by LanDrop 1.x", () => {
  it("is absent on a fresh install, and where there is no localStorage at all", () => {
    expect(loadLegacyState(storage({}))).toBeNull();
    expect(loadLegacyState(storage({ "landrop-theme": "{}" }))).toBeNull();
    expect(loadLegacyState(null)).toBeNull();
  });

  it("is read into a snapshot", () => {
    const legacy = loadLegacyState(
      storage({
        "landrop-devices": JSON.stringify([{ id: "laptop", alias: "Laptop" }]),
        "landrop-active-device": "laptop",
        "landrop-messages": JSON.stringify([
          { id: "m1", peerId: "laptop", direction: "sent", text: "old", timestamp: "2025-01-01" },
          { junk: true },
        ]),
        "landrop-settings": JSON.stringify({ n: false, pop: true }),
        "landrop-hotkeys": JSON.stringify({ quickSend: "F8" }),
      }),
    );
    expect(legacy).toMatchObject({
      version: 1,
      activeDeviceId: "laptop",
      notificationsEnabled: false,
      popOnReceive: true,
      // Missing fields come from the defaults.
      hotkeys: { quickSend: "F8", enabled: false },
    });
    expect(legacy?.devices).toEqual([{ id: "laptop", alias: "Laptop" }]);
    expect(legacy?.messages?.map((message) => message.id)).toEqual(["m1"]);
    expect(legacy?.lastReadAt).toBeUndefined();
  });

  it("survives a key that holds something other than JSON", () => {
    const legacy = loadLegacyState(
      storage({ "landrop-messages": "{not json", "landrop-settings": "also not json" }),
    );
    expect(legacy).toMatchObject({ messages: [], notificationsEnabled: true, popOnReceive: false });
  });

  it("is hydrated as read: old history does not flood the unread badge", () => {
    const app = new AppState();
    const legacy = loadLegacyState(
      storage({
        "landrop-messages": JSON.stringify([
          {
            id: "m1",
            peerId: "laptop",
            direction: "received",
            text: "old",
            timestamp: "2025-01-01",
          },
        ]),
      }),
    );
    hydrateAppState(app, legacy, snapshotMessages(legacy as PersistedAppState));
    expect(app.conversations).toHaveLength(1);
    expect(app.totalUnread).toBe(0);
  });

  it("is removed key by key, leaving everything else in localStorage alone", () => {
    const store = storage({
      "landrop-devices": "[]",
      "landrop-active-device": "x",
      "landrop-messages": "[]",
      "landrop-activity": "[]",
      "landrop-settings": "{}",
      "landrop-receive-options": "{}",
      "landrop-hotkeys": "{}",
      "landrop-theme": "{}",
    });
    clearLegacyState(store);
    expect(store.keys()).toEqual(["landrop-theme"]);
    expect(() => clearLegacyState(null)).not.toThrow();
  });
});
