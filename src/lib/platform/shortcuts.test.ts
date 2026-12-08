import { beforeEach, describe, expect, it, vi } from "vitest";

/** A stand-in for the operating system's table of global shortcuts. */
const system = vi.hoisted(() => {
  const registered = new Set<string>();
  const calls: string[] = [];
  return {
    registered,
    calls,
    refuse: new Set<string>(),
    plugin: {
      isRegistered: async (shortcut: string) => registered.has(shortcut),
      register: async (shortcut: string) => {
        calls.push(`register ${shortcut}`);
        // Yield, as the real IPC call does, so overlapping changes would interleave.
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (system.refuse.has(shortcut)) throw new Error(`Couldn't parse "${shortcut}"`);
        registered.add(shortcut);
      },
      unregister: async (shortcut: string) => {
        calls.push(`unregister ${shortcut}`);
        await new Promise((resolve) => setTimeout(resolve, 0));
        registered.delete(shortcut);
      },
    },
  };
});
vi.mock("@tauri-apps/plugin-global-shortcut", () => system.plugin);
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), convertFileSrc: vi.fn() }));

async function shortcuts(userAgent = "Windows") {
  vi.stubGlobal("navigator", { userAgent });
  vi.resetModules();
  return import("./shortcuts");
}

beforeEach(() => {
  system.registered.clear();
  system.refuse.clear();
  system.calls.length = 0;
});

describe("setGlobalShortcut", () => {
  it("releases the previous shortcut before taking the next, in the order asked", async () => {
    const { setGlobalShortcut } = await shortcuts();
    const handler = () => {};
    // Three changes fired without waiting, as a settings field would.
    void setGlobalShortcut("F3", handler);
    void setGlobalShortcut("CTRL+SHIFT+F", handler);
    await setGlobalShortcut("ALT+F9", handler);
    expect(system.calls).toEqual([
      "register F3",
      "unregister F3",
      "register CTRL+SHIFT+F",
      "unregister CTRL+SHIFT+F",
      "register ALT+F9",
    ]);
    expect([...system.registered]).toEqual(["ALT+F9"]);
  });

  it("does nothing when the shortcut is already the active one", async () => {
    const { setGlobalShortcut } = await shortcuts();
    await setGlobalShortcut("F3", () => {});
    await setGlobalShortcut("F3", () => {});
    expect(system.calls).toEqual(["register F3"]);
  });

  it("releases the shortcut when asked for none", async () => {
    const { setGlobalShortcut } = await shortcuts();
    await setGlobalShortcut("F3", () => {});
    await setGlobalShortcut(null, () => {});
    expect([...system.registered]).toEqual([]);
    await setGlobalShortcut(null, () => {});
    expect(system.calls).toEqual(["register F3", "unregister F3"]);
  });

  it("rejects when the system refuses a shortcut, and still applies later changes", async () => {
    system.refuse.add("CTRL+");
    const { setGlobalShortcut } = await shortcuts();
    await setGlobalShortcut("F3", () => {});
    await expect(setGlobalShortcut("CTRL+", () => {})).rejects.toThrow(/parse/);
    // The old shortcut was released first, so nothing is registered now.
    expect([...system.registered]).toEqual([]);
    await setGlobalShortcut("F4", () => {});
    expect([...system.registered]).toEqual(["F4"]);
  });

  it("takes over a registration left behind by a reloaded page", async () => {
    system.registered.add("F3");
    const { setGlobalShortcut } = await shortcuts();
    await setGlobalShortcut("F3", () => {});
    expect(system.calls).toEqual(["unregister F3", "register F3"]);
  });

  it("never touches the plugin on mobile", async () => {
    const { setGlobalShortcut } = await shortcuts("Android");
    await setGlobalShortcut("F3", () => {});
    expect(system.calls).toEqual([]);
  });
});
