import { describe, expect, it, vi } from "vitest";
import type { setGlobalShortcut } from "$lib/platform/shortcuts";
import { AppState } from "$lib/state/app-state.svelte";
import { quickSend, syncQuickSendHotkey, type QuickSendSources } from "./hotkeys.svelte";

// The module's defaults reach for the Tauri runtime; every test passes its own.
vi.mock("$lib/platform/clipboard", () => ({ getClipboardFiles: vi.fn() }));
vi.mock("$lib/platform/files", () => ({ getExplorerSelection: vi.fn(), getFileInfo: vi.fn() }));
vi.mock("$lib/platform/shortcuts", () => ({ setGlobalShortcut: vi.fn() }));
vi.mock("$lib/platform/window", () => ({ windowShow: vi.fn() }));

const laptop = { id: "laptop", alias: "Laptop", device_type: "desktop", ip: "192.168.1.10" };

function sources(selection: string[], clipboard: string[] = []) {
  return {
    explorerSelection: vi.fn(async () => selection),
    clipboardFiles: vi.fn(async () => clipboard),
    fileInfo: vi.fn<QuickSendSources["fileInfo"]>(async (path) => ({
      name: path.split("\\").pop() ?? path,
      size_bytes: 1,
      type: ".txt",
    })),
    showWindow: vi.fn(async () => {}),
  } satisfies QuickSendSources;
}

describe("the quick-send shortcut", () => {
  it("queues the files selected in the file manager for the open conversation", async () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    const from = sources(["C:\\a.txt", "C:\\b.txt"], ["C:\\copied.txt"]);

    await quickSend(app, from);

    expect(app.draft.files.map((file) => file.path)).toEqual(["C:\\a.txt", "C:\\b.txt"]);
    expect(app.draft.files[0].info?.name).toBe("a.txt");
    expect(from.clipboardFiles).not.toHaveBeenCalled();
    expect(from.showWindow).toHaveBeenCalledOnce();
  });

  it("takes copied files when nothing is selected", async () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    await quickSend(app, sources([], ["C:\\copied.txt"]));
    expect(app.draft.files.map((file) => file.path)).toEqual(["C:\\copied.txt"]);
  });

  it("keeps the files for the user to choose a recipient when no conversation is open", async () => {
    const app = new AppState();
    await quickSend(app, sources(["C:\\a.txt"]));
    expect(app.drafts.unassignedFileCount).toBe(1);
  });

  it("keeps the original target through asynchronous selection and clipboard lookups", async () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.upsertDevice({ ...laptop, id: "other" });
    const pending = quickSend(app, sources([], ["/notes.txt"]));
    app.setActiveDevice("other");
    await pending;
    expect(app.drafts.get("laptop").files[0].path).toBe("/notes.txt");
    expect(app.draft.hasFiles).toBe(false);
  });

  it("only brings the window forward when there is nothing to send", async () => {
    const app = new AppState();
    const from = sources([]);
    from.explorerSelection.mockRejectedValueOnce(new Error("no explorer window"));
    await quickSend(app, from);
    expect(app.drafts.hasAny).toBe(false);
    expect(from.showWindow).toHaveBeenCalledOnce();
  });

  it("queues for the conversation that was open when the key was pressed", async () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.upsertDevice({ ...laptop, id: "phone" });
    const from = sources(["C:\\a.txt"]);
    from.fileInfo.mockImplementationOnce(async () => {
      // The user switches conversations while the file is being looked at.
      app.setActiveDevice("phone");
      return null;
    });
    await quickSend(app, from);
    expect(app.drafts.get("laptop").files).toHaveLength(1);
    expect(app.drafts.get("phone").files).toHaveLength(0);
  });
});

describe("keeping the system shortcut in step with the settings", () => {
  type SetShortcut = typeof setGlobalShortcut;

  function setup() {
    const app = new AppState();
    const notify = vi.fn<(message: string) => void>();
    const setShortcut = vi.fn<SetShortcut>(async () => {});
    return { app, notify, setShortcut };
  }

  it("registers the shortcut when hotkeys are on and releases it when they are off", async () => {
    const { app, notify, setShortcut } = setup();
    await syncQuickSendHotkey(app, notify, setShortcut);
    expect(setShortcut).toHaveBeenLastCalledWith(null, expect.any(Function));

    app.settings.updateHotkeys({ enabled: true, quickSend: "CTRL+SHIFT+L" });
    await syncQuickSendHotkey(app, notify, setShortcut);
    expect(setShortcut).toHaveBeenLastCalledWith("CTRL+SHIFT+L", expect.any(Function));
  });

  it("records why the system refused, and clears that once a shortcut is accepted", async () => {
    const { app, notify, setShortcut } = setup();
    app.settings.updateHotkeys({ enabled: true, quickSend: "F3" });
    setShortcut.mockRejectedValueOnce("already taken");

    await syncQuickSendHotkey(app, notify, setShortcut);
    expect(app.settings.hotkeyError).toBe("F3 could not be registered: already taken");
    expect(app.logs.entries.at(-1)).toMatchObject({ level: "warn" });
    // At startup nobody is looking at the field: the log and the page carry it.
    expect(notify).not.toHaveBeenCalled();

    app.settings.updateHotkeys({ quickSend: "F4" });
    await syncQuickSendHotkey(app, notify, setShortcut);
    expect(app.settings.hotkeyError).toBe("");
  });

  it("interrupts only someone who is changing the shortcut right now", async () => {
    const { app, notify, setShortcut } = setup();
    app.activeView = "settings";
    app.settings.updateHotkeys({ enabled: true, quickSend: "F3" });
    setShortcut.mockRejectedValueOnce("already taken");
    await syncQuickSendHotkey(app, notify, setShortcut);
    expect(notify).toHaveBeenCalledExactlyOnceWith("Couldn't register F3");
  });

  it("ignores the answer for a shortcut the user has already replaced", async () => {
    const { app, notify, setShortcut } = setup();
    app.settings.updateHotkeys({ enabled: true, quickSend: "F3" });
    let refuse!: (reason: unknown) => void;
    setShortcut.mockReturnValueOnce(new Promise((_resolve, reject) => (refuse = reject)));

    const first = syncQuickSendHotkey(app, notify, setShortcut);
    app.settings.updateHotkeys({ quickSend: "F4" });
    await syncQuickSendHotkey(app, notify, setShortcut);
    refuse("already taken");
    await first;

    expect(app.settings.hotkeyError).toBe("");
  });
});
