import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChatController } from "$lib/chat/chat-controller";
import { fakePorts } from "$lib/chat/testing";
import { exportAppState } from "$lib/persistence/snapshot";
import { AppState } from "$lib/state/app-state.svelte";
import type { PersistedAppState } from "$lib/state/model";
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
  return {
    calls,
    handlers,
    unlisten,
    listener,
    load: vi.fn(),
    save: vi.fn(),
    loadLegacy: vi.fn(),
    clearLegacy: vi.fn(),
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
  const notify = vi.fn<(message: string) => void>();
  const onNotificationTarget = vi.fn();
  const stop = startApp(
    { app, controller, autosave },
    { notify, onNotificationTarget, micaEnabled: () => mica },
  );
  /** Resolves once the sequence has run to its end: discovery started, then one last quiet step. */
  const started = async () => {
    await vi.waitFor(() => expect(backend.calls).toContain("start lan service"));
    await nextTask();
  };
  return { app, autosave, notify, onNotificationTarget, stop, started };
}

const saved = (messages: PersistedAppState["messages"] = []): PersistedAppState => ({
  version: 2,
  devices: [],
  activeDeviceId: null,
  messages,
  notificationsEnabled: false,
  popOnReceive: false,
  receiveOptions: {},
  hotkeys: { quickSend: "F3", enabled: false },
});

beforeEach(() => {
  backend.calls.length = 0;
  for (const name of EVENTS) backend.unlisten[name].mockClear();
  backend.load.mockReset().mockResolvedValue(null);
  backend.save.mockReset().mockResolvedValue(undefined);
  backend.loadLegacy.mockReset().mockReturnValue(null);
  backend.clearLegacy.mockReset();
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

  it("applies the saved state and only then lets autosave write", async () => {
    backend.load.mockResolvedValue(
      saved([
        { id: "m1", peerId: "laptop", direction: "received", text: "hi", timestamp: "2026-01-01" },
      ]),
    );
    const { app, autosave, started } = setup();
    expect(autosave.ready).toBe(false);
    await started();
    expect(app.messages.get("m1")?.text).toBe("hi");
    expect(app.settings.notificationsEnabled).toBe(false);
    expect(autosave.ready).toBe(true);
    // What was just read is not written back.
    autosave.check();
    expect(backend.save).not.toHaveBeenCalled();
  });

  it("never lets autosave write when the saved state could not be read", async () => {
    backend.load.mockRejectedValue(new Error("expected value at line 1 column 1"));
    backend.loadLegacy.mockReturnValue(saved());
    const { app, autosave, notify, started } = setup();
    await started();

    expect(autosave.ready).toBe(false);
    app.messages.receiveText({ peerId: "laptop", text: "new", id: "m1" });
    autosave.check();
    await autosave.flush();
    expect(backend.save).not.toHaveBeenCalled();
    // An unreadable file is not a first run: the 1.x state is not migrated over it.
    expect(backend.loadLegacy).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledExactlyOnceWith(
      "Couldn't read saved history — nothing will be saved this session",
    );
    expect(app.logs.entries.some((entry) => entry.level === "error")).toBe(true);
    // The rest of the app still starts.
    expect(backend.calls).toContain("start lan service");
  });

  it("takes over the state of LanDrop 1.x once: saved first, old keys removed after", async () => {
    const legacy = saved([
      { id: "old", peerId: "laptop", direction: "sent", text: "1.x", timestamp: "2025-01-01" },
    ]);
    backend.loadLegacy.mockReturnValue(legacy);
    backend.save.mockImplementation(async () => {
      expect(backend.clearLegacy).not.toHaveBeenCalled();
    });
    const { app, started } = setup();
    await started();
    expect(app.messages.get("old")).toBeDefined();
    expect(backend.save).toHaveBeenCalledExactlyOnceWith(legacy);
    expect(backend.clearLegacy).toHaveBeenCalledOnce();
  });

  it("keeps the 1.x keys when their content could not be saved in the new place", async () => {
    backend.loadLegacy.mockReturnValue(saved());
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
    backend.load.mockResolvedValue(
      saved([
        {
          id: "m1",
          peerId: "laptop",
          direction: "received",
          text: "",
          timestamp: "2026-01-01",
          attachments: [{ name: "a.txt", path: "C:\\gone\\a.txt", type: "file" }],
        },
      ]),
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
    expect(backend.calls).toEqual([]);
    expect(early.notify).not.toHaveBeenCalled();
  });
});
