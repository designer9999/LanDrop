import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

import { BridgeError, errorCode, invokeCommand, toBridgeError } from "./bridge";

beforeEach(() => {
  mocks.invoke.mockReset();
});

describe("invokeCommand", () => {
  it("passes the command, its arguments and its options through as given", async () => {
    mocks.invoke.mockResolvedValue("ok");
    await expect(invokeCommand("get_status")).resolves.toBe("ok");
    expect(mocks.invoke).toHaveBeenLastCalledWith("get_status");
    await invokeCommand("open_file", { path: "/a" });
    expect(mocks.invoke).toHaveBeenLastCalledWith("open_file", { path: "/a" });
    const headers = { headers: { "x-mime": "image/png" } };
    const bytes = new Uint8Array([1]);
    await invokeCommand("save_clipboard_image", bytes, headers);
    expect(mocks.invoke).toHaveBeenLastCalledWith("save_clipboard_image", bytes, headers);
  });

  it("rejects with a BridgeError carrying the backend's code and message", async () => {
    mocks.invoke.mockRejectedValue({ code: "cancelled", message: "cancelled" });
    const error = await invokeCommand("lan_send_files").catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(BridgeError);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ code: "cancelled", message: "cancelled", name: "BridgeError" });
  });

  it("keeps a plugin's plain-string refusal readable, with no code to match", async () => {
    mocks.invoke.mockRejectedValue("Only content:// URIs can be read");
    await expect(invokeCommand("read_content_uri")).rejects.toMatchObject({
      code: "unknown",
      message: "Only content:// URIs can be read",
    });
  });
});

describe("toBridgeError", () => {
  it("reads every shape a rejection can take", () => {
    const original = new BridgeError("storage", "disk full");
    expect(toBridgeError(original)).toBe(original);
    expect(toBridgeError({ code: "io", message: "no such file" })).toMatchObject({
      code: "io",
      message: "no such file",
    });
    const thrown = new TypeError("ipc down");
    expect(toBridgeError(thrown)).toMatchObject({ code: "unknown", message: "ipc down" });
    expect(toBridgeError(thrown).cause).toBe(thrown);
    expect(toBridgeError("busy")).toMatchObject({ code: "unknown", message: "busy" });
    expect(toBridgeError(undefined)).toMatchObject({ code: "unknown", message: "Unknown error" });
    expect(toBridgeError({ message: "Check your connection" })).toMatchObject({
      code: "unknown",
      message: "Check your connection",
    });
    // Half of the shape is not the shape.
    expect(toBridgeError({ code: 5, message: "x" })).toMatchObject({ code: "unknown" });
  });
});

describe("errorCode", () => {
  it("is the code of a backend error, raw or converted, and unknown otherwise", () => {
    expect(errorCode({ code: "peer_unreachable", message: "offline" })).toBe("peer_unreachable");
    expect(errorCode(new BridgeError("timeout", "slow"))).toBe("timeout");
    expect(errorCode("cancelled")).toBe("unknown");
    expect(errorCode(new Error("cancelled"))).toBe("unknown");
  });
});
