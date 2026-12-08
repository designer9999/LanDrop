import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChatController } from "$lib/chat/chat-controller";
import { fakePorts } from "$lib/chat/testing";
import { HistoryWriter } from "$lib/persistence/history-writer";
import { exportAppState } from "$lib/persistence/snapshot";
import { BridgeError } from "$lib/platform/bridge";
import { AppState } from "$lib/state/app-state.svelte";
import type { MessageEntry, PersistedAppState } from "$lib/state/model";
import type { SnackbarAction } from "$lib/state/snackbar.svelte";
import { Autosave } from "./autosave.svelte";
import { startApp } from "./bootstrap";

/** The backend and the saved state, as the startup sequence sees them. */
const backend = vi.hoisted(() => {
  const calls: string[] = [];
  const handlers: Record<string, (...args: never[]) => void> = {};
  const unlisten: Record<string, ReturnType<typeof vi.fn>> = {};
  /** An event subscription that records its handler and hands back a spy to unlisten with. */
  function listener(name: string) {
    unlisten[name] = vi.fn();
    return vi.fn(async (handler: (...args: never[]) => void) => {
      calls.push(`listen ${name}`);
      handlers[name] = handler;
      return unlisten[name];
    });
  }
  /** The history database: its rows by id, in the order stored, and whether the import ran. */
  const db = { rows: new Map<string, { id: string }>(), imported: false };
  return {
    calls,
    handlers,
    unlisten,
    listener,
    db,
    load: vi.fn(),
    save: vi.fn(),
    loadLegacy: vi.fn(),
    clearLegacy: vi.fn(),
    historyLoad: vi.fn(async () => {
      calls.push("load history");
      return {
        messages: [...db.rows.values()],
        imported: db.imported,
        quarantined: null as string | null,
      };
    }),
    historyImport: vi.fn(async (messages: readonly { id: string }[]) => {
      calls.push("import");
      if (db.imported) return { inserted: 0, alreadyImported: true };
      let inserted = 0;
      for (const message of messages) {
        if (db.rows.has(message.id)) continue;
        db.rows.set(message.id, message);
        inserted += 1;
      }
      db.imported = true;
      return { inserted, alreadyImported: false };
    }),
    historyApply: vi.fn(async (upserts: readonly { id: string }[], deletes: readonly string[]) => {
      calls.push("apply");
      for (const id of deletes) db.rows.delete(id);
      for (const message of upserts) db.rows.set(message.id, message);
    }),
    backup: vi.fn(),
    quarantine: vi.fn(),
    getStatus: vi.fn(),
    startLanService: vi.fn(),
    refreshLanDiscovery: vi.fn(),
    getReceiveFolderSettings: vi.fn(),
    onNotificationActivation: vi.fn(),
    getFileInfo: vi.fn(),
    applyMica: vi.fn(),
  };
});

vi.mock("$lib/persistence/app-store", () => ({
  loadPersistedAppState: backend.load,
  savePersistedAppState: backend.save,
}));
vi.mock("$lib/persistence/snapshot", async (original) => ({
  ...(await original<typeof import("$lib/persistence/snapshot")>()),
  loadLegacyState: backend.loadLegacy,
  clearLegacyState: backend.clearLegacy,
}));
vi.mock("$lib/platform/history", () => ({
  historyLoad: backend.historyLoad,
  historyImportLegacy: backend.historyImport,
  historyApply: backend.historyApply,
  backupAppStateFile: backend.backup,
  quarantineAppStateFile: backend.quarantine,
}));
vi.mock("$lib/platform/events", () => ({
  onLanLog: backend.listener("log"),
  onLanPeerDiscovered: backend.listener("peer-discovered"),
  onLanPeerLost: backend.listener("peer-lost"),
  onTailscaleStatus: backend.listener("tailscale"),
  onLanTextReceived: backend.listener("text"),
  onLanFilesReceived: backend.listener("files"),
  onLanChatEvent: backend.listener("chat-event"),
  onTransferProgress: backend.listener("progress"),
}));
vi.mock("$lib/platform/files", () => ({ getFileInfo: backend.getFileInfo }));
vi.mock("$lib/platform/lan", () => ({
  getStatus: backend.getStatus,
  startLanService: backend.startLanService,
  refreshLanDiscovery: backend.refreshLanDiscovery,
}));
vi.mock("$lib/platform/notifications", () => ({
  onNotificationActivation: backend.onNotificationActivation,
}));
vi.mock("$lib/platform/settings", () => ({
  getReceiveFolderSettings: backend.getReceiveFolderSettings,
}));
vi.mock("$lib/platform/window", () => ({ applyMica: backend.applyMica }));

/** Lets every promise that is already settled run its continuations. */
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

const EVENTS = [
  "log",
  "peer-discovered",
  "peer-lost",
  "tailscale",
  "text",
  "files",
  "chat-event",
  "progress",
];

function setup({ mica = false } = {}) {
  const app = new AppState();
  const controller = new ChatController(app, fakePorts().ports);
  const autosave = new Autosave({
    snapshot: () => exportAppState(app),
    save: backend.save,
    onError: vi.fn(),
  });
  const history = new HistoryWriter({ apply: backend.historyApply, onError: vi.fn() });
  app.messages.onChanged = (previous, next) => history.record(previous, next);
  const notify = vi.fn<(message: string, action?: SnackbarAction) => void>();
  const reload = vi.fn();
  const onNotificationTarget = vi.fn();
  const stop = startApp(
    { app, controller, autosave, history },
    { notify, reload, onNotificationTarget, micaEnabled: () => mica },
  );
  /** Resolves once the sequence has run to its end: discovery started, then one last quiet step. */
  const started = async () => {
    await vi.waitFor(() => expect(backend.calls).toContain("start lan service"));
    await nextTask();
  };
  return { app, autosave, history, notify, reload, onNotificationTarget, stop, started };
}

const message = (id: string, extra: Partial<MessageEntry> = {}): MessageEntry => ({
  id,
  peerId: "laptop",
  direction: "received",
  text: id,
  timestamp: `2026-01-01T00:00:0${id.length}.000Z`,
  ...extra,
});

/** A snapshot as the current version writes it: no messages. */
const saved = (): PersistedAppState => ({
  version: 3,
  devices: [],
  activeDeviceId: null,
  notificationsEnabled: false,
  popOnReceive: false,
  receiveOptions: {},
  hotkeys: { quickSend: "F3", enabled: false },
});

/** A snapshot as LanDrop 2.0 wrote it, messages and all. */
const savedV2 = (messages: MessageEntry[]): PersistedAppState => ({
  ...saved(),
  version: 2,
  messages,
});

/** What the snapshot write was called with last. */
const lastSaved = () => backend.save.mock.lastCall?.[0] as PersistedAppState | undefined;

beforeEach(() => {
  backend.calls.length = 0;
  backend.db.rows.clear();
  backend.db.imported = false;
  for (const name of EVENTS) backend.unlisten[name].mockClear();
  backend.load.mockReset().mockResolvedValue(null);
  backend.save.mockReset().mockImplementation(async () => {
    backend.calls.push("save");
  });
  backend.loadLegacy.mockReset().mockReturnValue(null);
  backend.clearLegacy.mockReset();
  // Back to the fake database, dropping what a test asked of one call.
  backend.historyLoad.mockReset();
  backend.historyImport.mockReset();
  backend.historyApply.mockReset();
  backend.backup.mockReset().mockImplementation(async () => {
    backend.calls.push("backup");
    return true;
  });
  backend.quarantine.mockReset().mockResolvedValue("C:\\data\\app-state.json.unreadable-1");
  backend.getStatus
    .mockReset()
    .mockResolvedValue({ ok: true, app_version: "2.0.1", local_ip: "192.168.1.5" });
  backend.startLanService.mockReset().mockImplementation(async () => {
    backend.calls.push("start lan service");
  });
  backend.refreshLanDiscovery.mockReset().mockResolvedValue(undefined);
  backend.getReceiveFolderSettings.mockReset().mockResolvedValue({
    default_out_folder: " D:\\Downloads ",
    peer_folders: { laptop: "D:\\Laptop" },
    sort_by_date: true,
  });
  backend.onNotificationActivation.mockReset().mockResolvedValue(vi.fn());
  backend.getFileInfo.mockReset().mockResolvedValue(null);
  backend.applyMica.mockReset().mockResolvedValue(undefined);
});

describe("the startup sequence", () => {
  it("subscribes to every backend event before it starts discovery", async () => {
    const { started } = setup();
    await started();
    const startedAt = backend.calls.indexOf("start lan service");
    for (const name of EVENTS) {
      expect(backend.calls.indexOf(`listen ${name}`)).toBeGreaterThanOrEqual(0);
      expect(backend.calls.indexOf(`listen ${name}`)).toBeLessThan(startedAt);
    }
  });

  it("restores the snapshot and the stored history, and only then lets either be written", async () => {
    backend.load.mockResolvedValue(saved());
    backend.db.rows.set("m1", message("m1", { text: "hi" }));
    const { app, autosave, history, started } = setup();
    expect(autosave.ready).toBe(false);
    expect(history.ready).toBe(false);
    await started();
    expect(app.messages.get("m1")?.text).toBe("hi");
    expect(app.settings.notificationsEnabled).toBe(false);
    expect(autosave.ready).toBe(true);
    expect(history.ready).toBe(true);
    // What was just read is not written back.
    autosave.check();
    await history.flush();
    expect(backend.save).not.toHaveBeenCalled();
    expect(backend.historyApply).not.toHaveBeenCalled();
  });

  it("writes each later change to the history, and leaves the snapshot alone for it", async () => {
    backend.load.mockResolvedValue(saved());
    const { app, autosave, history, started } = setup();
    await started();
    app.messages.receiveText({ peerId: "laptop", text: "new", id: "m1" });
    autosave.check();
    await history.flush();
    expect(backend.historyApply).toHaveBeenCalledExactlyOnceWith(
      [expect.objectContaining({ id: "m1", text: "new" })],
      [],
    );
    expect(backend.save).not.toHaveBeenCalled();
  });

  it("writes no snapshot over a state file it could not read, and offers to reset it", async () => {
    backend.load.mockRejectedValue(new Error("expected value at line 1 column 1"));
    backend.loadLegacy.mockReturnValue(savedV2([message("legacy")]));
    backend.db.rows.set("m1", message("m1"));
    // The messages of the old state file moved into the history in an earlier run.
    backend.db.imported = true;
    const { app, autosave, history, notify, started } = setup();
    await started();

    expect(autosave.ready).toBe(false);
    app.settings.setNotifications(false);
    autosave.check();
    await autosave.flush();
    expect(backend.save).not.toHaveBeenCalled();
    // An unreadable file is not a first run: the 1.x state is not migrated over it.
    expect(backend.loadLegacy).not.toHaveBeenCalled();
    expect(app.logs.entries.some((entry) => entry.level === "error")).toBe(true);
    // The history is a file of its own: read, and written as usual.
    expect(app.messages.get("m1")).toBeDefined();
    expect(history.ready).toBe(true);
    expect(notify).toHaveBeenCalledExactlyOnceWith(
      "Couldn't read your settings and devices, so they won't be saved this session. Your messages are safe.",
      { label: "Reset", run: expect.any(Function) },
    );
    // The rest of the app still starts.
    expect(backend.calls).toContain("start lan service");
  });

  it("does not say the messages are safe while the unreadable file may still hold them", async () => {
    // Their move out of a version 2 state file has never run, and the file
    // that cannot be read may be that one.
    backend.load.mockRejectedValue(new Error("Access is denied. (os error 5)"));
    const { notify, started } = setup();
    await started();

    expect(notify).toHaveBeenCalledExactlyOnceWith(
      "Couldn't read your settings and devices, so they won't be saved this session.",
      { label: "Reset", run: expect.any(Function) },
    );
  });

  it("resets an unreadable state file by moving it aside and starting again", async () => {
    backend.load.mockRejectedValue(new Error("expected value at line 1 column 1"));
    const { app, history, notify, reload, started } = setup();
    await started();
    app.messages.receiveText({ peerId: "laptop", text: "just now", id: "m1" });

    notify.mock.lastCall?.[1]?.run();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(backend.quarantine).toHaveBeenCalledOnce();
    // What was waiting for the history is written before the page goes.
    expect(backend.db.rows.has("m1")).toBe(true);
    expect(history.pending).toBe(0);
  });

  it("starts again when the state file turns out to be readable, and stays put when it cannot be moved", async () => {
    backend.load.mockRejectedValue(new Error("Access is denied. (os error 5)"));
    const readable = setup();
    await readable.started();
    backend.quarantine.mockRejectedValueOnce(
      new BridgeError("invalid_input", "app-state.json can be read, so it was left in place"),
    );
    readable.notify.mock.lastCall?.[1]?.run();
    await vi.waitFor(() => expect(readable.reload).toHaveBeenCalledOnce());

    backend.calls.length = 0;
    const stuck = setup();
    await stuck.started();
    backend.quarantine.mockRejectedValueOnce(new BridgeError("io", "Access is denied"));
    stuck.notify.mock.lastCall?.[1]?.run();
    await vi.waitFor(() =>
      expect(stuck.notify).toHaveBeenLastCalledWith(
        "Couldn't reset your settings: Access is denied",
      ),
    );
    expect(stuck.reload).not.toHaveBeenCalled();
  });

  it("moves a version 2 snapshot's messages into the history: import, verify, back up, then rewrite", async () => {
    const old = [message("a"), message("b", { direction: "sent", status: "sending" })];
    backend.load.mockResolvedValue(savedV2(old));
    const { app, autosave, history, started } = setup();
    await started();

    expect(
      backend.calls.filter((call) => call !== "start lan service" && !call.startsWith("listen")),
    ).toEqual(["load history", "import", "load history", "backup", "save"]);
    expect(backend.historyImport).toHaveBeenCalledExactlyOnceWith([
      message("a"),
      // Stored the way the snapshot stored a send still in flight: failed, to retry.
      message("b", {
        direction: "sent",
        status: "failed",
        error: "Interrupted when LanDrop closed",
      }),
    ]);
    expect(lastSaved()).toMatchObject({ version: 3 });
    expect(lastSaved()).not.toHaveProperty("messages");
    expect(app.messages.all.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(autosave.ready).toBe(true);
    expect(history.ready).toBe(true);
  });

  it("keeps a version 2 snapshot as it is when the import fails, and still shows its messages", async () => {
    backend.load.mockResolvedValue(savedV2([message("a")]));
    backend.historyImport.mockRejectedValueOnce(
      new BridgeError("storage", "Message history could not be saved: disk I/O error"),
    );
    const { app, autosave, notify, started } = setup();
    await started();

    expect(app.messages.get("a")).toBeDefined();
    expect(backend.backup).not.toHaveBeenCalled();
    expect(backend.save).not.toHaveBeenCalled();
    expect(autosave.ready).toBe(false);
    app.settings.setNotifications(true);
    await autosave.flush();
    expect(backend.save).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledExactlyOnceWith(
      "Couldn't move your saved messages to the new history. They stay where they were for now.",
      undefined,
    );
  });

  it("does not drop the messages from the snapshot when the history does not show all of them", async () => {
    backend.load.mockResolvedValue(savedV2([message("a"), message("b")]));
    // The import reports success, but one message never reached the database.
    backend.historyImport.mockImplementationOnce(async (messages) => {
      backend.db.rows.set(messages[0].id, messages[0]);
      backend.db.imported = true;
      return { inserted: 2, alreadyImported: false };
    });
    const { app, autosave, started } = setup();
    await started();
    expect(backend.save).not.toHaveBeenCalled();
    expect(autosave.ready).toBe(false);
    expect(app.messages.all.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(app.logs.entries.some((entry) => entry.text.includes("1 of 2 messages"))).toBe(true);
  });

  it("adds what an earlier import missed, replacing nothing that is stored", async () => {
    backend.db.imported = true;
    const edited = message("a", { text: "edited since the import" });
    backend.db.rows.set("a", edited);
    backend.load.mockResolvedValue(savedV2([message("a"), message("b")]));
    const { app, started } = setup();
    await started();
    expect(backend.historyApply).toHaveBeenCalledExactlyOnceWith([message("b")], []);
    expect(backend.db.rows.get("a")).toBe(edited);
    expect(app.messages.get("a")?.text).toBe("edited since the import");
    expect(lastSaved()).toMatchObject({ version: 3 });
  });

  it("leaves everything as it is when the history cannot be opened, and says so", async () => {
    backend.load.mockResolvedValue(savedV2([message("a")]));
    backend.historyLoad.mockRejectedValueOnce(
      new BridgeError("storage", "Message history could not be opened: database is locked"),
    );
    const { app, autosave, history, notify, started } = setup();
    await started();

    // Shown from the snapshot, which stays as it is; the history is not touched.
    expect(app.messages.get("a")).toBeDefined();
    expect(history.ready).toBe(false);
    expect(autosave.ready).toBe(false);
    app.messages.receiveText({ peerId: "laptop", text: "new", id: "m2" });
    await history.flush();
    expect(backend.historyImport).not.toHaveBeenCalled();
    expect(backend.historyApply).not.toHaveBeenCalled();
    expect(backend.save).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledExactlyOnceWith(
      "Couldn't open your message history — new messages won't be saved this session",
      undefined,
    );
    expect(app.logs.entries.some((entry) => entry.text.includes("database is locked"))).toBe(true);
  });

  it("says that a damaged history was set aside", async () => {
    backend.load.mockResolvedValue(saved());
    backend.historyLoad.mockResolvedValueOnce({
      messages: [],
      imported: false,
      quarantined: "C:\\data\\history.sqlite3.corrupt-1765188000",
    });
    const { app, history, notify, started } = setup();
    await started();
    expect(history.ready).toBe(true);
    expect(notify).toHaveBeenCalledExactlyOnceWith(
      "Your message history was damaged and has been set aside. A new one was started.",
      undefined,
    );
    expect(
      app.logs.entries.some((entry) => entry.text.includes("history.sqlite3.corrupt-1765188000")),
    ).toBe(true);
  });

  it("does not rewrite a version 2 snapshot it could not back up", async () => {
    backend.load.mockResolvedValue(savedV2([message("a")]));
    backend.backup.mockRejectedValueOnce(
      new BridgeError("io", "Could not create app-state.v2.backup.json: denied"),
    );
    const { autosave, history, started } = setup();
    await started();
    expect(backend.db.rows.has("a")).toBe(true);
    expect(history.ready).toBe(true);
    expect(autosave.ready).toBe(false);
    expect(backend.save).not.toHaveBeenCalled();
  });

  it("takes over the state of LanDrop 1.x once: messages stored, saved, old keys removed after", async () => {
    const legacy = { ...savedV2([message("old", { direction: "sent" })]), version: 1 };
    backend.loadLegacy.mockReturnValue(legacy);
    backend.save.mockImplementation(async () => {
      expect(backend.clearLegacy).not.toHaveBeenCalled();
    });
    const { app, started } = setup();
    await started();
    expect(app.messages.get("old")).toBeDefined();
    expect(backend.db.rows.has("old")).toBe(true);
    // There is no file to back up: the state was in localStorage.
    expect(backend.backup).not.toHaveBeenCalled();
    expect(backend.save).toHaveBeenCalledOnce();
    expect(lastSaved()).toMatchObject({ version: 3 });
    expect(backend.clearLegacy).toHaveBeenCalledOnce();
  });

  it("keeps the 1.x keys when their content could not be saved in the new place", async () => {
    backend.loadLegacy.mockReturnValue({ ...saved(), version: 1 });
    backend.save.mockRejectedValue(new Error("disk full"));
    const { app, started } = setup();
    await started();
    expect(backend.clearLegacy).not.toHaveBeenCalled();
    expect(app.logs.entries.some((entry) => entry.text.includes("old copy is kept"))).toBe(true);
  });

  it("shows what the backend reports: address, version and receive folders", async () => {
    const { app, started } = setup();
    await started();
    expect(app.devices.localIp).toBe("192.168.1.5");
    expect(app.appVersion).toBe("2.0.1");
    expect(app.settings.receiveOptions).toEqual({ outFolder: "D:\\Downloads", sortByDate: true });
    app.upsertDevice({ id: "laptop", alias: "Laptop", device_type: "desktop", ip: "192.168.1.10" });
    expect(app.devices.get("laptop")?.outFolder).toBe("D:\\Laptop");
  });

  it("starts without receive folders or notification clicks when those cannot be read", async () => {
    backend.getReceiveFolderSettings.mockRejectedValue(new Error("no file"));
    backend.onNotificationActivation.mockRejectedValue(new Error("not on this platform"));
    const { app, started } = setup();
    await started();
    expect(app.devices.discoveryError).toBe("");
    expect(app.logs.entries.filter((entry) => entry.level === "warn")).toHaveLength(2);
  });

  it("restores the translucent backdrop only when it is switched on", async () => {
    const off = setup();
    await off.started();
    expect(backend.applyMica).not.toHaveBeenCalled();
    backend.calls.length = 0;
    const on = setup({ mica: true });
    await on.started();
    expect(backend.applyMica).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("routes backend events into the app", async () => {
    const { app, started } = setup();
    await started();
    const emit = (name: string, ...args: unknown[]) =>
      (backend.handlers[name] as (...args: unknown[]) => void)(...args);

    emit("peer-discovered", {
      id: "laptop",
      alias: "Laptop",
      device_type: "desktop",
      ip: "192.168.1.10",
      port: 53318,
    });
    emit("text", { peer_id: "laptop", text: "hello", id: "m1" });
    emit("tailscale", { state: "available", message: "Connected" });
    emit("log", "success", "Listening on 53318");
    emit("log", "verbose", "an unknown level reads as info");
    emit("peer-lost", "laptop");

    expect(app.devices.get("laptop")).toMatchObject({ alias: "Laptop", online: false });
    expect(app.messages.get("m1")?.text).toBe("hello");
    expect(app.devices.tailscaleStatus?.state).toBe("available");
    expect(app.logs.entries.map((entry) => entry.level)).toEqual(
      expect.arrayContaining(["success", "info", "warn"]),
    );
  });

  it("keeps listening when discovery cannot start, says why, and a later Refresh works", async () => {
    const portInUse =
      "Cannot listen on TCP port 29171 after 5 attempts: Only one usage of each socket address " +
      "(protocol/network address/port) is normally permitted. (os error 10048)";
    backend.startLanService.mockImplementation(async () => {
      backend.calls.push("start lan service");
      throw portInUse;
    });
    const { app, notify, started } = setup();
    await started();

    // Why discovery is off and how to get it back, shown once, where the
    // devices would be: not also as a snackbar.
    expect(app.devices.discoveryError).toBe(
      "Port 29171 is in use by another app, perhaps another copy of LanDrop. Close it, then try again.",
    );
    expect(notify).not.toHaveBeenCalled();
    expect(app.logs.entries.some((entry) => entry.text.includes(portInUse))).toBe(true);
    // The listeners stay, so the peers a later Refresh finds reach the app.
    for (const name of EVENTS) expect(backend.unlisten[name]).not.toHaveBeenCalled();
    const { rescanDevices } = await import("../features/peers/discovery");
    await expect(rescanDevices(app)).resolves.toBe(true);
    expect(app.devices.discoveryError).toBe("");
    (backend.handlers["peer-discovered"] as (peer: unknown) => void)({
      id: "laptop",
      alias: "Laptop",
      device_type: "desktop",
      ip: "192.168.1.10",
      port: 53318,
    });
    expect(app.devices.get("laptop")?.online).toBe(true);
  });

  it("still repairs stored paths when discovery cannot start", async () => {
    backend.startLanService.mockRejectedValue(new Error("network down"));
    backend.load.mockResolvedValue(saved());
    backend.db.rows.set(
      "m1",
      message("m1", { attachments: [{ name: "a.txt", path: "C:\\gone\\a.txt", type: "file" }] }),
    );
    const { app } = setup();
    await vi.waitFor(() => expect(app.devices.discoveryError).not.toBe(""));
    await vi.waitFor(() => expect(backend.getFileInfo).toHaveBeenCalled());
    expect(app.devices.discoveryError).toBe(
      "Discovery is off: network down. Try again, or check the debug log in Settings.",
    );
  });

  it("gives up cleanly when a backend event cannot be subscribed to", async () => {
    const { onLanFilesReceived } = await import("$lib/platform/events");
    vi.mocked(onLanFilesReceived).mockRejectedValueOnce(new Error("event system down"));
    const { app, notify } = setup();
    await vi.waitFor(() => expect(app.devices.discoveryError).not.toBe(""));

    expect(backend.calls).not.toContain("start lan service");
    expect(app.devices.discoveryError).toBe(
      "LanDrop could not start. Check the debug log in Settings.",
    );
    // Said once, where the devices would be.
    expect(notify).not.toHaveBeenCalled();
    // The subscriptions that did succeed are not left behind.
    for (const name of EVENTS.filter((event) => event !== "files")) {
      expect(backend.unlisten[name]).toHaveBeenCalledOnce();
    }
  });

  it("reports a backend that does not answer at all", async () => {
    backend.getStatus.mockRejectedValue(new Error("ipc unavailable"));
    const { app } = setup();
    await vi.waitFor(() => expect(app.devices.discoveryError).not.toBe(""));
    expect(app.logs.entries.at(-1)?.text).toContain("Application startup failed");
    expect(backend.calls).not.toContain("start lan service");
  });

  it("releases its subscriptions when stopped, and takes none after being stopped mid-way", async () => {
    const running = setup();
    await running.started();
    running.stop();
    for (const name of EVENTS) expect(backend.unlisten[name]).toHaveBeenCalledOnce();

    for (const name of EVENTS) backend.unlisten[name].mockClear();
    backend.calls.length = 0;
    const early = setup();
    early.stop();
    await vi.waitFor(() => expect(backend.load).toHaveBeenCalledTimes(2));
    await nextTask();
    // Only the reads that had started: nothing applied, nothing subscribed to.
    expect(backend.calls).toEqual(["load history"]);
    expect(early.notify).not.toHaveBeenCalled();
  });
});
