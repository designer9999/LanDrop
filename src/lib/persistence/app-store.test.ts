import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PersistedAppState } from "$lib/state/model";

const mocks = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@tauri-apps/plugin-store", () => ({ load: mocks.load }));

const saved: PersistedAppState = {
  version: 2,
  devices: [],
  activeDeviceId: null,
  messages: [],
  notificationsEnabled: true,
  popOnReceive: false,
  receiveOptions: {},
  hotkeys: { quickSend: "F3", enabled: false },
};

function fakeStore(overrides: Record<string, unknown> = {}) {
  return {
    get: vi.fn(async () => undefined as PersistedAppState | undefined),
    set: vi.fn(async () => {}),
    save: vi.fn(async () => {}),
    reload: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    ...overrides,
  };
}

async function freshModule() {
  vi.resetModules();
  return import("./app-store");
}

beforeEach(() => {
  mocks.load.mockReset();
});

describe("loading saved state", () => {
  it("returns what the store holds without reading the file a second time", async () => {
    const store = fakeStore({ get: vi.fn(async () => saved) });
    mocks.load.mockResolvedValue(store);
    const { loadPersistedAppState } = await freshModule();
    expect(await loadPersistedAppState()).toEqual(saved);
    expect(store.reload).not.toHaveBeenCalled();
  });

  it.each([
    "The system cannot find the file specified. (os error 2)",
    "The system cannot find the path specified. (os error 3)",
    "No such file or directory (os error 2)",
  ])("treats a missing file as a first run: %s", async (message) => {
    const store = fakeStore({ reload: vi.fn(async () => Promise.reject(message)) });
    mocks.load.mockResolvedValue(store);
    const { loadPersistedAppState, savePersistedAppState } = await freshModule();
    expect(await loadPersistedAppState()).toBeNull();
    await savePersistedAppState(saved);
    expect(store.set).toHaveBeenCalledWith("app-state", saved);
    expect(store.save).toHaveBeenCalledOnce();
  });

  it("treats an empty file as a first run: there is nothing in it to protect", async () => {
    // What an interrupted write leaves behind; refusing to save would never recover.
    const message = "Failed to deserialize store. EOF while parsing a value at line 1 column 0";
    const store = fakeStore({ reload: vi.fn(async () => Promise.reject(message)) });
    mocks.load.mockResolvedValue(store);
    const { loadPersistedAppState, savePersistedAppState } = await freshModule();
    expect(await loadPersistedAppState()).toBeNull();
    await expect(savePersistedAppState(saved)).resolves.toBeUndefined();
  });

  it("treats a readable file without saved state as a first run", async () => {
    const store = fakeStore();
    mocks.load.mockResolvedValue(store);
    const { loadPersistedAppState, savePersistedAppState } = await freshModule();
    expect(await loadPersistedAppState()).toBeNull();
    await expect(savePersistedAppState(saved)).resolves.toBeUndefined();
  });
});

describe("a state file that cannot be read", () => {
  // The store plugin swallows read and parse errors when it opens a file and
  // hands back an empty store; only an explicit reload reports them.
  it.each([
    "Failed to deserialize store. expected value at line 1 column 1",
    "Failed to deserialize store. EOF while parsing a string at line 1 column 4096",
    "Access is denied. (os error 5)",
    "Permission denied (os error 13)",
  ])("fails the load instead of reporting an empty history: %s", async (message) => {
    const store = fakeStore({ reload: vi.fn(async () => Promise.reject(message)) });
    mocks.load.mockResolvedValue(store);
    const { loadPersistedAppState } = await freshModule();
    await expect(loadPersistedAppState()).rejects.toThrow(message);
  });

  it("never writes over it for the rest of the session", async () => {
    const store = fakeStore({
      reload: vi.fn(async () => Promise.reject("Failed to deserialize store. EOF")),
    });
    mocks.load.mockResolvedValue(store);
    const { loadPersistedAppState, savePersistedAppState } = await freshModule();
    await expect(loadPersistedAppState()).rejects.toThrow();
    await expect(savePersistedAppState(saved)).rejects.toThrow(/not saved/i);
    expect(store.set).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
    expect(mocks.load).toHaveBeenCalledOnce();
  });

  it("releases the empty store so the plugin cannot save it when the app exits", async () => {
    const store = fakeStore({
      reload: vi.fn(async () => Promise.reject("Failed to deserialize store. EOF")),
    });
    mocks.load.mockResolvedValue(store);
    const { loadPersistedAppState } = await freshModule();
    await expect(loadPersistedAppState()).rejects.toThrow();
    expect(store.close).toHaveBeenCalledOnce();
  });

  it("refuses to save when the store itself could not be opened", async () => {
    mocks.load.mockImplementation(async () => {
      throw new Error("plugin store not found");
    });
    const { loadPersistedAppState, savePersistedAppState } = await freshModule();
    await expect(loadPersistedAppState()).rejects.toThrow("plugin store not found");
    await expect(savePersistedAppState(saved)).rejects.toThrow(/not saved/i);
  });

  it("refuses to save before anything was loaded", async () => {
    const store = fakeStore();
    mocks.load.mockResolvedValue(store);
    const { savePersistedAppState } = await freshModule();
    await expect(savePersistedAppState(saved)).rejects.toThrow(/not saved/i);
    expect(store.set).not.toHaveBeenCalled();
  });
});

describe("capabilities the load check depends on", () => {
  // Permissions granted on every platform (capabilities without a platform list).
  const directory = resolve(process.cwd(), "src-tauri/capabilities");
  const granted = readdirSync(directory)
    .filter((file) => file.endsWith(".json"))
    .map((file) => JSON.parse(readFileSync(resolve(directory, file), "utf8")))
    .filter((capability) => !capability.platforms)
    .flatMap((capability) =>
      capability.permissions.map((permission: string | { identifier: string }) =>
        typeof permission === "string" ? permission : permission.identifier,
      ),
    );
  const grantsAny = (...permissions: string[]) =>
    permissions.some((permission) => granted.includes(permission));

  it("may reload the store, which is what tells an unreadable file from a missing one", () => {
    expect(grantsAny("store:default", "store:allow-reload")).toBe(true);
  });

  it("may close the store, so the plugin cannot write an empty one over the file at exit", () => {
    expect(grantsAny("core:default", "core:resources:default", "core:resources:allow-close")).toBe(
      true,
    );
  });
});
