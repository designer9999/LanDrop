import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), readContentUri: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
  convertFileSrc: (path: string) => `asset://${path}`,
}));
// Content URIs are read by the backend command behind readContentUri.
vi.mock("./android", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./android")>()),
  readContentUri: mocks.readContentUri,
}));
// A ten-byte budget, so a test can push the cache over it with a tiny file.
vi.mock("./blob-url-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./blob-url-cache")>()),
  BLOB_CACHE_BUDGET_BYTES: 10,
}));

const URI = "content://media/external/video/media/7";
let created: Blob[];
let revoked: string[];

async function media(userAgent: string) {
  vi.stubGlobal("navigator", { userAgent });
  vi.resetModules();
  return import("./media");
}

beforeEach(() => {
  vi.resetAllMocks();
  created = [];
  revoked = [];
  const createObjectURL = URL.createObjectURL.bind(URL);
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    created.push(blob as Blob);
    return createObjectURL(blob as Blob);
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
    revoked.push(url);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Android content:// media", () => {
  it("copies a video into a Blob typed by its file name, not as an image", async () => {
    mocks.readContentUri.mockResolvedValue(new Uint8Array([1, 2, 3]));
    const { getMediaUrl } = await media("Android");
    const url = await getMediaUrl(URI, { name: "clip.webm", kind: "video" });
    expect(url).toMatch(/^blob:/);
    expect(created).toHaveLength(1);
    expect(created[0].type).toBe("video/webm");
    expect(created[0].size).toBe(3);
  });

  it("types a name without an extension by the kind of the attachment", async () => {
    mocks.readContentUri.mockResolvedValue(new Uint8Array([1]));
    const { getMediaUrl, getThumbnail } = await media("Android");
    await getMediaUrl(URI, { name: "7", kind: "video" });
    await getThumbnail("content://media/external/images/media/8", 320, { kind: "image" });
    expect(created.map((blob) => blob.type)).toEqual(["video/mp4", "image/jpeg"]);
  });

  it("reads a file once however many tiles and viewers show it", async () => {
    mocks.readContentUri.mockResolvedValue(new Uint8Array([1, 2, 3]));
    const { getMediaUrl, getThumbnail } = await media("Android");
    const hint = { name: "photo.jpg", kind: "image" } as const;
    const [first, second] = await Promise.all([
      getThumbnail(URI, 320, hint),
      getThumbnail(URI, 640, hint),
    ]);
    const third = await getMediaUrl(URI, hint);
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(mocks.readContentUri).toHaveBeenCalledOnce();
    expect(created).toHaveLength(1);
  });

  it("revokes an over-budget Blob once its last consumer releases it", async () => {
    mocks.readContentUri.mockResolvedValue(new Uint8Array(20));
    const { getMediaUrl, releaseMediaUrl } = await media("Android");
    const url = await getMediaUrl(URI, { name: "clip.mp4", kind: "video" });
    expect(await getMediaUrl(URI, { name: "clip.mp4", kind: "video" })).toBe(url);

    releaseMediaUrl(url);
    expect(revoked).toEqual([]);
    releaseMediaUrl(url);
    expect(revoked).toEqual([url]);

    // Gone from the cache: showing it again reads the file again.
    const again = await getMediaUrl(URI, { name: "clip.mp4", kind: "video" });
    expect(again).not.toBe(url);
    expect(mocks.readContentUri).toHaveBeenCalledTimes(2);
  });

  it("keeps a small released Blob for the next time it is shown", async () => {
    mocks.readContentUri.mockResolvedValue(new Uint8Array(4));
    const { getThumbnail, releaseMediaUrl } = await media("Android");
    const url = await getThumbnail(URI, 320, { name: "photo.jpg", kind: "image" });
    releaseMediaUrl(url);
    expect(revoked).toEqual([]);
    expect(await getThumbnail(URI, 320, { name: "photo.jpg", kind: "image" })).toBe(url);
    expect(mocks.readContentUri).toHaveBeenCalledOnce();
  });

  it("reports an unreadable URI as unavailable and tries again next time", async () => {
    mocks.readContentUri.mockRejectedValueOnce(new Error("permission revoked"));
    mocks.readContentUri.mockResolvedValueOnce(new Uint8Array([1]));
    const { getMediaUrl } = await media("Android");
    expect(await getMediaUrl(URI, { kind: "image" })).toBeNull();
    expect(await getMediaUrl(URI, { kind: "image" })).toMatch(/^blob:/);
  });

  it("ignores releases of URLs it does not own", async () => {
    const { releaseMediaUrl } = await media("Android");
    releaseMediaUrl(null);
    releaseMediaUrl("asset://C:/dl/a.png");
    releaseMediaUrl("blob:unknown");
    expect(revoked).toEqual([]);
  });
});

describe("media on disk", () => {
  beforeEach(() => {
    mocks.invoke.mockImplementation(async (command: string, args: { paths?: string[] }) => {
      if (command === "allow_media_paths") return args.paths;
      if (command === "get_thumbnail") return "C:\\cache\\thumb.jpg";
      return undefined;
    });
  });

  it("serves a file through the asset protocol without copying it", async () => {
    const { getMediaUrl } = await media("Windows");
    expect(await getMediaUrl("C:\\dl\\clip.mp4")).toBe("asset://C:\\dl\\clip.mp4");
    expect(mocks.readContentUri).not.toHaveBeenCalled();
    expect(created).toEqual([]);
  });

  it("asks the backend for a thumbnail of an image it can decode", async () => {
    const { getThumbnail } = await media("Windows");
    expect(await getThumbnail("C:\\dl\\photo.jpg", 640)).toBe("asset://C:\\cache\\thumb.jpg");
    expect(mocks.invoke).toHaveBeenCalledWith("get_thumbnail", {
      path: "C:\\dl\\photo.jpg",
      maxPx: 640,
    });
  });

  it("shows an image the backend cannot thumbnail at full size", async () => {
    const { getThumbnail } = await media("Windows");
    expect(await getThumbnail("C:\\dl\\photo.avif")).toBe("asset://C:\\dl\\photo.avif");
    expect(mocks.invoke).not.toHaveBeenCalledWith("get_thumbnail", expect.anything());
  });

  it("lets the largest thumbnail on screen stand in for a picture that is larger still", async () => {
    const { standInFor, thumbnailShown } = await media("Windows");
    const photo = "C:\\Photos\\sunset.jpg";
    expect(standInFor(photo)).toBeNull();
    thumbnailShown(photo, { src: "tile", naturalWidth: 320, naturalHeight: 240 }, 320);
    expect(standInFor(photo)).toBe("tile");
    thumbnailShown(photo, { src: "large", naturalWidth: 480, naturalHeight: 640 }, 640);
    thumbnailShown(photo, { src: "tile", naturalWidth: 320, naturalHeight: 240 }, 320);
    expect(standInFor(photo)).toBe("large");
  });

  it("has nothing stand in for a picture its thumbnail shows whole", async () => {
    const { standInFor, thumbnailShown } = await media("Windows");
    thumbnailShown("icon.png", { src: "icon", naturalWidth: 64, naturalHeight: 64 }, 320);
    expect(standInFor("icon.png")).toBeNull();
  });

  it("does not hold on to the URL of a content:// file, which will be revoked", async () => {
    const { standInFor, thumbnailShown } = await media("Android");
    const uri = "content://media/external/images/7";
    thumbnailShown(uri, { src: "blob:1", naturalWidth: 4000, naturalHeight: 3000 }, 640);
    expect(standInFor(uri)).toBeNull();
  });

  it("remembers the shape of a picture for the next time it is on the page", async () => {
    const { noteShape, shapeOf } = await media("Windows");
    expect(shapeOf("a.jpg")).toBeNull();
    expect(noteShape("a.jpg", 1600, 900)).toBeCloseTo(16 / 9);
    // A thumbnail that failed to load has no size, and does not undo what is known.
    expect(noteShape("a.jpg", 0, 0)).toBeCloseTo(16 / 9);
    expect(shapeOf("a.jpg")).toBeCloseTo(16 / 9);
  });
});
