import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("navigator", { userAgent: "Android" });
});
afterEach(() => vi.unstubAllGlobals());

describe("Android camera and gallery", () => {
  it("returns ordered private copies with sizes and capture provenance, without reading bytes", async () => {
    const { pickCameraMedia } = await import("./android");
    const photo = "/private/camera-1/IMG_001.jpg";
    const clip = "/private/camera-2/Trip.MP4";
    mocks.invoke.mockResolvedValue({
      items: [
        { path: photo, size: 4012, captured: true },
        { path: clip, size: 720000000, captured: false },
      ],
    });
    expect(await pickCameraMedia()).toEqual([
      {
        path: photo,
        info: { name: "IMG_001.jpg", size_bytes: 4012, type: ".jpg" },
        mediaSource: "capture",
      },
      {
        path: clip,
        info: { name: "Trip.MP4", size_bytes: 720000000, type: ".mp4" },
        mediaSource: "library",
      },
    ]);
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("plugin:file-helper|pickMedia");
  });

  it("treats Back as cancellation and reports native failures", async () => {
    const { pickCameraMedia } = await import("./android");
    mocks.invoke.mockResolvedValueOnce({ items: [] }).mockRejectedValueOnce("Camera unavailable");
    expect(await pickCameraMedia()).toEqual([]);
    await expect(pickCameraMedia()).rejects.toThrow("Camera unavailable");
  });
});

describe("Android attachment export", () => {
  it("passes only the path to native scoped-storage export without reading file bytes", async () => {
    mocks.invoke.mockResolvedValue({ savedPath: "content://media/external/downloads/42" });
    const { downloadFile } = await import("./android");
    expect(await downloadFile("/data/user/0/app/files/received/report.pdf")).toBe(
      "content://media/external/downloads/42",
    );
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("plugin:file-helper|saveToDownloads", {
      path: "/data/user/0/app/files/received/report.pdf",
    });
  });

  it("surfaces native cancellation and storage errors", async () => {
    mocks.invoke.mockRejectedValue(new Error("Save cancelled"));
    const { downloadFile } = await import("./android");
    await expect(downloadFile("/attachment.pdf")).rejects.toThrow("Save cancelled");
  });

  it("does not report success when Android returns no destination", async () => {
    mocks.invoke.mockResolvedValue({});
    const { downloadFile } = await import("./android");
    await expect(downloadFile("/attachment.pdf")).rejects.toThrow("saved destination");
  });
});

describe("naming a content URI", () => {
  it("uses the name Android's resolver gives", async () => {
    mocks.invoke.mockResolvedValue({ name: "Holiday.JPG", mimeType: "image/jpeg" });
    const { contentFileName, contentFileInfo } = await import("./android");
    expect(await contentFileName("content://media/external/images/media/7")).toBe("Holiday.JPG");
    expect(await contentFileInfo("content://media/external/images/media/7")).toEqual({
      name: "Holiday.JPG",
      size_bytes: 0,
      type: ".jpg",
    });
    expect(mocks.invoke).toHaveBeenCalledWith("plugin:file-helper|getFileName", {
      uri: "content://media/external/images/media/7",
    });
  });

  it.each([
    ["the resolver fails", () => mocks.invoke.mockRejectedValue(new Error("no provider"))],
    ["the resolver has no name", () => mocks.invoke.mockResolvedValue({ name: "", mimeType: "" })],
  ])("falls back to what the URI itself says when %s", async (_case, arrange) => {
    arrange();
    const { contentFileName } = await import("./android");
    expect(await contentFileName("content://downloads/documents/report%20final.pdf")).toBe(
      "report final.pdf",
    );
  });

  it("makes up a name from the kind of media the URI mentions", async () => {
    const { fallbackContentName } = await import("./android");
    expect(fallbackContentName("content://media/external/images/media/7", 42)).toBe("IMG_42.jpg");
    expect(fallbackContentName("content://media/external/video/media/9", 42)).toBe("VID_42.mp4");
    expect(fallbackContentName("content://com.android.providers/document/123", 42)).toBe("file_42");
  });

  it("reads a URI that is not valid percent-encoding as it is", async () => {
    const { fallbackContentName } = await import("./android");
    expect(fallbackContentName("content://files/100%/notes.txt")).toBe("notes.txt");
  });

  it("gives a name without an extension the bare-dot type", async () => {
    mocks.invoke.mockResolvedValue({ name: "README", mimeType: "text/plain" });
    const { contentFileInfo } = await import("./android");
    expect((await contentFileInfo("content://x/1")).type).toBe(".");
  });
});

describe("reading a content URI", () => {
  it("asks the backend's content-URI reader, never the fs plugin", async () => {
    mocks.invoke.mockResolvedValue(new Uint8Array([7, 8]).buffer);
    const { readContentUri } = await import("./android");
    const uri = "content://media/external/images/media/7";
    expect(await readContentUri(uri)).toEqual(new Uint8Array([7, 8]));
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("read_content_uri", { uri });
  });

  it("accepts the bytes as a number array where the IPC has no raw responses", async () => {
    mocks.invoke.mockResolvedValue([0, 127, 255]);
    const { readContentUri } = await import("./android");
    expect(await readContentUri("content://x/1")).toEqual(new Uint8Array([0, 127, 255]));
  });

  it("passes the backend's refusal on", async () => {
    mocks.invoke.mockRejectedValue("Only content:// URIs can be read");
    const { readContentUri } = await import("./android");
    await expect(readContentUri("file:///data/device_id.txt")).rejects.toThrow(
      "Only content:// URIs can be read",
    );
  });
});

describe("preparing an outgoing batch", () => {
  it("passes real file paths through without touching them", async () => {
    const { prepareSendPaths } = await import("./android");
    expect(await prepareSendPaths(["/sdcard/a.txt"])).toEqual([
      { originalPath: "/sdcard/a.txt", sendPath: "/sdcard/a.txt", historyPath: "/sdcard/a.txt" },
    ]);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("copies a content URI once into a send file and a history file, under its real name", async () => {
    const uri = "content://media/external/images/media/7";
    const bytes = new Uint8Array([1, 2, 3]);
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "read_content_uri") return bytes.slice().buffer;
      if (command === "plugin:file-helper|getFileName") return { name: "été.jpg", mimeType: "" };
      if (command === "save_temp_for_send") return "/cache/send/été.jpg";
      if (command === "save_history_file") return "/files/media_history/été.jpg";
      return undefined;
    });
    const { prepareSendPaths } = await import("./android");

    expect(await prepareSendPaths([uri])).toEqual([
      {
        originalPath: uri,
        sendPath: "/cache/send/été.jpg",
        historyPath: "/files/media_history/été.jpg",
      },
    ]);
    expect(mocks.invoke).toHaveBeenCalledWith("read_content_uri", { uri });
    expect(
      mocks.invoke.mock.calls.filter(([command]) => command === "read_content_uri"),
    ).toHaveLength(1);
    // The fs plugin is never used: the webview holds no file-read permission.
    const headers = { headers: { "x-file-name": encodeURIComponent("été.jpg") } };
    expect(mocks.invoke).toHaveBeenCalledWith("save_temp_for_send", bytes, headers);
    expect(mocks.invoke).toHaveBeenCalledWith("save_history_file", bytes, headers);
  });

  it("leaves a URI it cannot read as it is, for the send to report", async () => {
    const uri = "content://media/external/images/media/7";
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "read_content_uri") throw new Error("permission revoked");
      return { name: "a.jpg", mimeType: "" };
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { prepareSendPaths } = await import("./android");
    expect(await prepareSendPaths([uri])).toEqual([
      { originalPath: uri, sendPath: uri, historyPath: uri },
    ]);
    vi.restoreAllMocks();
  });

  it("removes its own send copies afterwards without failing when that does not work", async () => {
    mocks.invoke.mockRejectedValue(new Error("busy"));
    const { cleanupSendCache, stagedSendPaths } = await import("./android");
    const paths = stagedSendPaths([
      { originalPath: "/sdcard/a.txt", sendPath: "/sdcard/a.txt", historyPath: "/sdcard/a.txt" },
      { originalPath: "content://7", sendPath: "/cache/send/1/b.jpg", historyPath: "/h/b.jpg" },
    ]);
    expect(paths).toEqual(["/cache/send/1/b.jpg"]);
    await expect(cleanupSendCache(paths)).resolves.toBeUndefined();
    // Only this batch's copies: a send still in flight keeps its own.
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("cleanup_send_cache", { paths });
  });

  it("asks nothing of the backend when the batch staged no copies", async () => {
    const { cleanupSendCache } = await import("./android");
    await cleanupSendCache([]);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});
