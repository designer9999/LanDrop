import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

beforeEach(() => {
  vi.resetModules();
  mocks.invoke.mockReset();
  vi.stubGlobal("navigator", { userAgent: "Android" });
});
afterEach(() => vi.unstubAllGlobals());

describe("sending files on Android", () => {
  it("removes only this batch's staged copies, also when the send fails", async () => {
    mocks.invoke.mockImplementation(async (command: string) => {
      switch (command) {
        case "plugin:file-helper|getFileName":
          return { name: "b.jpg", mimeType: "image/jpeg" };
        case "read_content_uri":
          return new Uint8Array([1, 2]).buffer;
        case "save_temp_for_send":
          return "/cache/send/1/b.jpg";
        case "save_history_file":
          return "/files/media_history/b.jpg";
        case "lan_send_files":
          throw { code: "cancelled", message: "cancelled" };
        default:
          return null;
      }
    });
    const { lanSendFiles } = await import("./lan");

    await expect(
      lanSendFiles("laptop", ["/sdcard/a.txt", "content://media/7"]),
    ).rejects.toMatchObject({ name: "BridgeError", code: "cancelled" });
    expect(mocks.invoke).toHaveBeenCalledWith("lan_send_files", {
      peerId: "laptop",
      paths: ["/sdcard/a.txt", "/cache/send/1/b.jpg"],
      peerIp: undefined,
      messageId: undefined,
      replyTo: undefined,
      replyPreview: undefined,
    });
    expect(mocks.invoke).toHaveBeenCalledWith("cleanup_send_cache", {
      paths: ["/cache/send/1/b.jpg"],
    });
  });
});
