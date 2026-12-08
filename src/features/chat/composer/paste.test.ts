import { describe, expect, it, vi } from "vitest";
import { attachPaste, planPaste, type PasteTarget } from "./paste";

const png = { name: "image.png", type: "image/png" };
const photo = { name: "photo.jpg", type: "image/jpeg" };
const clip = { name: "clip.mp4", type: "video/mp4" };

describe("planPaste", () => {
  it("saves a screenshot from its bytes when no file was copied", () => {
    expect(planPaste([png], [])).toEqual({ paths: [], blobs: [png], rejected: 0 });
  });

  it("attaches every copied file by path, media and documents alike", () => {
    // Explorer copy of a photo and a PDF: the webview also exposes the photo's bytes.
    const paths = ["C:\\docs\\photo.jpg", "C:\\docs\\report.pdf"];
    expect(planPaste([photo], paths)).toEqual({ paths, blobs: [], rejected: 0 });
  });

  it("uses the copied file instead of a second, renamed copy of its bytes", () => {
    // A copied video must keep its own name and extension, not become paste_*.png.
    expect(planPaste([clip], ["C:\\videos\\clip.mp4"])).toEqual({
      paths: ["C:\\videos\\clip.mp4"],
      blobs: [],
      rejected: 0,
    });
  });

  it("rejects bytes the backend cannot store under the right extension", () => {
    const svg = { name: "logo.svg", type: "image/svg+xml" };
    expect(planPaste([png, clip, svg], [])).toEqual({ paths: [], blobs: [png], rejected: 2 });
  });

  it("accepts the stored image types whatever their letter case", () => {
    const types = ["image/png", "IMAGE/JPEG", "image/jpg", "image/gif", "image/webp", "image/bmp"];
    const items = types.map((type) => ({ type }));
    expect(planPaste(items, []).blobs).toEqual(items);
  });

  it("does nothing for a plain text paste", () => {
    expect(planPaste([], [])).toEqual({ paths: [], blobs: [], rejected: 0 });
  });
});

describe("attachPaste", () => {
  function target(copied: string[] = []) {
    return {
      copiedPaths: vi.fn(async () => copied),
      attachPaths: vi.fn(async (_paths: string[]) => {}),
      attachBytes: vi.fn(async (_item: { type: string }) => {}),
      notify: vi.fn<(message: string) => void>(),
    } satisfies PasteTarget<{ type: string }>;
  }

  it("attaches copied files by path and leaves their bytes alone", async () => {
    const sink = target(["C:\\docs\\photo.jpg"]);
    await attachPaste([photo], sink);
    expect(sink.attachPaths).toHaveBeenCalledExactlyOnceWith(["C:\\docs\\photo.jpg"]);
    expect(sink.attachBytes).not.toHaveBeenCalled();
    expect(sink.notify).not.toHaveBeenCalled();
  });

  it("stores a screenshot and attaches the stored file", async () => {
    const sink = target();
    await attachPaste([png], sink);
    expect(sink.attachBytes).toHaveBeenCalledExactlyOnceWith(png);
    expect(sink.attachPaths).not.toHaveBeenCalled();
  });

  it("goes on with the other images when one cannot be stored, and says which failed", async () => {
    const sink = target();
    sink.attachBytes.mockRejectedValueOnce("disk full");
    await attachPaste([png, photo], sink);
    expect(sink.attachBytes).toHaveBeenCalledTimes(2);
    expect(sink.notify).toHaveBeenCalledExactlyOnceWith("Couldn't paste: disk full");
  });

  it("says once that bytes it cannot store have to be attached as files", async () => {
    const sink = target();
    await attachPaste([clip, { type: "image/svg+xml" }], sink);
    expect(sink.attachBytes).not.toHaveBeenCalled();
    expect(sink.notify).toHaveBeenCalledExactlyOnceWith(
      "That can't be pasted here — attach the file instead",
    );
  });

  it("does nothing for a plain text paste", async () => {
    const sink = target();
    await attachPaste([], sink);
    expect(sink.attachPaths).not.toHaveBeenCalled();
    expect(sink.attachBytes).not.toHaveBeenCalled();
    expect(sink.notify).not.toHaveBeenCalled();
  });
});
