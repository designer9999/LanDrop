import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PersistedAppState } from "$lib/state/model";

const mocks = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@tauri-apps/plugin-store", () => ({ load: mocks.load }));

const saved: PersistedAppState = {
  version: 3,
  devices: [],
  activeDeviceId: null,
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

  it("treats a readable file without saved state as a first run", async () => {
    const store = fakeStore();
    mocks.load.mockResolvedValue(store);
    const { loadPersistedAppState, savePersistedAppState } = await freshModule();
    expect(await loadPersistedAppState()).toBeNull();
    await expect(savePersistedAppState(saved)).resolves.toBeUndefined();
  });
});

describe("a state file that cannot be parsed", () => {
  // The store plugin swallows read and parse errors when it opens a file and
  // hands back an empty store; only an explicit reload reports them.
  it.each([
    "Failed to deserialize store. expected value at line 1 column 1",
    "Failed to deserialize store. EOF while parsing a string at line 1 column 4096",
    "Failed to deserialize store. EOF while parsing a value at line 1 column 0",
  ])("reads as nothing saved, and the next save replaces it: %s", async (message) => {
    const store = fakeStore({ reload: vi.fn(async () => Promise.reject(message)) });
    mocks.load.mockResolvedValue(store);
    const { loadPersistedAppState, savePersistedAppState } = await freshModule();
    expect(await loadPersistedAppState()).toBeNull();
    await savePersistedAppState(saved);
    expect(store.set).toHaveBeenCalledWith("app-state", saved);
    expect(store.save).toHaveBeenCalledOnce();
    expect(store.close).not.toHaveBeenCalled();
  });
});

describe("a state file that cannot be read right now", () => {
  it.each([
    "Access is denied. (os error 5)",
    "Permission denied (os error 13)",
    "The process cannot access the file because it is being used by another process. (os error 32)",
  ])("fails the load: %s", async (message) => {
    const store = fakeStore({ reload: vi.fn(async () => Promise.reject(message)) });
    mocks.load.mockResolvedValue(store);
    const { loadPersistedAppState } = await freshModule();
    await expect(loadPersistedAppState()).rejects.toThrow(message);
  });

  it("releases the empty store so the plugin cannot save it over the file when the app exits", async () => {
    const store = fakeStore({
      reload: vi.fn(async () => Promise.reject("Access is denied. (os error 5)")),
    });
    mocks.load.mockResolvedValue(store);
    const { loadPersistedAppState } = await freshModule();
    await expect(loadPersistedAppState()).rejects.toThrow();
    expect(store.close).toHaveBeenCalledOnce();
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

  it("may reload the store, which is what tells a locked file from a missing one", () => {
    expect(grantsAny("store:default", "store:allow-reload")).toBe(true);
  });

  it("may close the store, so the plugin cannot write an empty one over the file at exit", () => {
    expect(grantsAny("core:default", "core:resources:default", "core:resources:allow-close")).toBe(
      true,
    );
  });
});
