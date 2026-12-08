import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

import {
  backupAppStateFile,
  historyApply,
  historyImportLegacy,
  historyLoad,
  historyLoadConversation,
  quarantineAppStateFile,
} from "./history";

beforeEach(() => {
  mocks.invoke.mockReset();
});

describe("the history commands", () => {
  it("are called by their names with their arguments", async () => {
    mocks.invoke.mockResolvedValue(null);
    const upserts = [{ id: "m1" }];
    await historyApply(upserts, ["m0"]);
    expect(mocks.invoke).toHaveBeenLastCalledWith("history_apply", { upserts, deletes: ["m0"] });
    await historyImportLegacy(upserts);
    expect(mocks.invoke).toHaveBeenLastCalledWith("history_import_legacy", { messages: upserts });
    await historyLoadConversation("laptop", null, 50);
    expect(mocks.invoke).toHaveBeenLastCalledWith("history_load_conversation", {
      peerId: "laptop",
      before: null,
      limit: 50,
    });
    await backupAppStateFile();
    expect(mocks.invoke).toHaveBeenLastCalledWith("backup_app_state_file");
    await quarantineAppStateFile();
    expect(mocks.invoke).toHaveBeenLastCalledWith("quarantine_app_state_file");
  });

  it("loads the history as the backend returns it", async () => {
    const loaded = { messages: [{ id: "m1" }], imported: true, quarantined: null };
    mocks.invoke.mockResolvedValue(loaded);
    await expect(historyLoad()).resolves.toEqual(loaded);
    expect(mocks.invoke).toHaveBeenLastCalledWith("history_load");
  });

  it("refuses an answer that is not a history, rather than show it as an empty one", async () => {
    mocks.invoke.mockResolvedValue(null);
    await expect(historyLoad()).rejects.toMatchObject({ name: "BridgeError" });
    mocks.invoke.mockResolvedValue({ messages: "none" });
    await expect(historyLoad()).rejects.toThrow();
  });

  it("passes the reason a database could not be opened on, with its code", async () => {
    mocks.invoke.mockRejectedValue({
      code: "storage",
      message: "Message history could not be opened: database is locked",
    });
    await expect(historyLoad()).rejects.toMatchObject({
      code: "storage",
      message: "Message history could not be opened: database is locked",
    });
  });
});
