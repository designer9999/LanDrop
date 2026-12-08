import { describe, expect, it } from "vitest";
import { attachmentType, planPaste } from "./attachments";

const png = { name: "image.png", type: "image/png" };
const photo = { name: "photo.jpg", type: "image/jpeg" };
const clip = { name: "clip.mp4", type: "video/mp4" };

describe("attachmentType", () => {
  it("types only what the backend serves as media", () => {
    expect(attachmentType("a.PNG")).toBe("image");
    expect(attachmentType("a.mkv")).toBe("video");
    expect(attachmentType("logo.svg")).toBe("file");
    expect(attachmentType("clip.avi")).toBe("file");
  });
});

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
