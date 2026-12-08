import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AUDIO_EXTS,
  IMAGE_EXTS,
  THUMBNAIL_EXTS,
  VIDEO_EXTS,
  canThumbnail,
  fileExtension,
  fileExtensionLabel,
  fileNameFromPath,
  fileSizeStr,
  getReceivedFolderPath,
  isAudio,
  isImage,
  isVideo,
  joinReceivePath,
  limitHistoryItems,
  mediaMimeFromName,
} from "./file-utils";

describe("fileNameFromPath", () => {
  it("takes the last segment of either separator style", () => {
    expect(fileNameFromPath("C:\\dl\\a.txt")).toBe("a.txt");
    expect(fileNameFromPath("/home/u/dl/a.txt")).toBe("a.txt");
    expect(fileNameFromPath("a.txt")).toBe("a.txt");
  });

  it("falls back when there is no segment", () => {
    expect(fileNameFromPath("", "file")).toBe("file");
    expect(fileNameFromPath("///", "file")).toBe("file");
  });
});

describe("fileExtension", () => {
  it("returns only the final extension of a multi-dot name", () => {
    expect(fileExtension("archive.tar.gz")).toBe(".gz");
  });

  it("treats a leading-dot name as the extension itself", () => {
    expect(fileExtension(".gitignore")).toBe(".gitignore");
  });

  it("returns empty for a trailing dot or no dot at all", () => {
    expect(fileExtension("name.")).toBe("");
    expect(fileExtension("noext")).toBe("");
    expect(fileExtension("")).toBe("");
  });

  it("accepts a bare extension and normalizes case", () => {
    expect(fileExtension(".PNG")).toBe(".png");
    expect(fileExtension("Photo.JPEG")).toBe(".jpeg");
  });

  it("uses the file name, not a dotted directory", () => {
    expect(fileExtension("/home/u/.config/readme")).toBe("");
  });
});

describe("fileExtensionLabel", () => {
  it("uppercases without the dot and falls back", () => {
    expect(fileExtensionLabel("a.pdf")).toBe("PDF");
    expect(fileExtensionLabel("noext")).toBe("FILE");
    expect(fileExtensionLabel("noext", "DOC")).toBe("DOC");
  });
});

describe("media type detection", () => {
  it("classifies images and videos", () => {
    expect(isImage("a.PNG")).toBe(true);
    expect(isImage(".webp")).toBe(true);
    expect(isImage("a.mp4")).toBe(false);
    expect(isVideo("clip.MKV")).toBe(true);
    expect(isVideo("a.png")).toBe(false);
  });

  /** A `const NAME: &[&str] = &[...]` list from the Rust source, with dots. */
  function rustList(file: string, name: string): string[] {
    const source = readFileSync(resolve(process.cwd(), "src-tauri/src", file), "utf8");
    const match = new RegExp(`const ${name}: &\\[&str\\] = &\\[([^\\]]*)\\]`).exec(source);
    if (!match) throw new Error(`${name} not found in ${file}`);
    return [...match[1].matchAll(/"([^"]+)"/g)].map(([, ext]) => `.${ext}`).sort();
  }

  // The backend refuses anything outside its own lists, so a type listed only
  // here renders as a broken tile or a player that never plays.
  it("lists exactly the media types the backend serves", () => {
    expect([...IMAGE_EXTS].sort()).toEqual(rustList("media/scope.rs", "MEDIA_IMAGE_EXTS"));
    expect([...VIDEO_EXTS].sort()).toEqual(rustList("media/scope.rs", "MEDIA_VIDEO_EXTS"));
    expect([...AUDIO_EXTS].sort()).toEqual(rustList("media/scope.rs", "MEDIA_AUDIO_EXTS"));
    expect([...THUMBNAIL_EXTS].sort()).toEqual(rustList("media/thumbnails.rs", "THUMBNAIL_EXTS"));
    // The lists hold what was agreed, not only what the other side holds.
    expect([...AUDIO_EXTS].sort()).toEqual(
      [".m4a", ".weba", ".ogg", ".opus", ".mp3", ".wav", ".aac", ".flac"].sort(),
    );
  });

  it("classifies audio, and keeps WebM as video", () => {
    expect(isAudio("voice-note-1.M4A")).toBe(true);
    expect(isAudio("note.weba")).toBe(true);
    expect(isAudio("song.mp3")).toBe(true);
    expect(isAudio("clip.webm")).toBe(false);
    expect(isVideo("clip.webm")).toBe(true);
    expect(isAudio("a.mp4")).toBe(false);
  });

  it("treats formats the backend will not serve as plain files", () => {
    expect(isImage("logo.svg")).toBe(false);
    expect(isVideo("clip.avi")).toBe(false);
    expect(isImage("photo.avif")).toBe(true);
    expect(isImage("photo.JFIF")).toBe(true);
  });

  it("knows which images the backend can thumbnail", () => {
    expect(canThumbnail("C:\\dl\\photo.JPG")).toBe(true);
    expect(canThumbnail("photo.avif")).toBe(false);
    expect(canThumbnail("sticker.apng")).toBe(false);
    expect(canThumbnail("clip.mp4")).toBe(false);
  });

  it("maps a media name to the MIME type of its own kind", () => {
    expect(mediaMimeFromName("a.png")).toBe("image/png");
    expect(mediaMimeFromName("a.avif")).toBe("image/avif");
    expect(mediaMimeFromName("a.jfif")).toBe("image/jpeg");
    expect(mediaMimeFromName("clip.webm")).toBe("video/webm");
    expect(mediaMimeFromName("clip.MOV")).toBe("video/quicktime");
    expect(mediaMimeFromName("VID_1.mp4")).toBe("video/mp4");
    expect(mediaMimeFromName("clip.mkv")).toBe("video/x-matroska");
    expect(mediaMimeFromName("voice.m4a")).toBe("audio/mp4");
    expect(mediaMimeFromName("voice.weba")).toBe("audio/webm");
    expect(mediaMimeFromName("voice.ogg")).toBe("audio/ogg");
    expect(mediaMimeFromName("song.MP3")).toBe("audio/mpeg");
  });

  it("falls back to the stated kind when the name has no known extension", () => {
    expect(mediaMimeFromName("content-1234", "video")).toBe("video/mp4");
    expect(mediaMimeFromName("content-1234", "image")).toBe("image/jpeg");
    expect(mediaMimeFromName("content-1234")).toBe("image/jpeg");
    expect(mediaMimeFromName("content-1234", "audio")).toBe("audio/mp4");
  });
});

describe("fileSizeStr", () => {
  it("switches unit exactly at each 1024 boundary", () => {
    expect(fileSizeStr(0)).toBe("0 B");
    expect(fileSizeStr(1023)).toBe("1023 B");
    expect(fileSizeStr(1024)).toBe("1.0 KB");
    expect(fileSizeStr(1024 * 1024 - 1)).toBe("1024.0 KB");
    expect(fileSizeStr(1024 * 1024)).toBe("1.0 MB");
    expect(fileSizeStr(1024 * 1024 * 1024 - 1)).toBe("1024.0 MB");
    expect(fileSizeStr(1024 * 1024 * 1024)).toBe("1.0 GB");
  });
});

describe("getReceivedFolderPath", () => {
  it("walks up one level per extra path segment", () => {
    expect(getReceivedFolderPath("C:\\dl\\docs\\a.txt", "docs/a.txt")).toBe("C:\\dl\\docs");
    expect(getReceivedFolderPath("C:\\dl\\top\\sub\\a.txt", "top/sub/a.txt")).toBe("C:\\dl\\top");
    expect(getReceivedFolderPath("/home/u/dl/docs/a.txt", "docs/a.txt")).toBe("/home/u/dl/docs");
  });

  it("leaves a loose file path untouched", () => {
    expect(getReceivedFolderPath("C:\\dl\\a.txt", "a.txt")).toBe("C:\\dl\\a.txt");
  });
});

describe("joinReceivePath", () => {
  it("uses the base folder's separator style", () => {
    expect(joinReceivePath("C:\\dl", "a/b.txt")).toBe("C:\\dl\\a\\b.txt");
    expect(joinReceivePath("/home/u/dl", "a/b.txt")).toBe("/home/u/dl/a/b.txt");
  });

  it("normalizes trailing and leading separators", () => {
    expect(joinReceivePath("C:\\dl\\\\", "\\a.txt")).toBe("C:\\dl\\a.txt");
    expect(joinReceivePath("/home/u/dl/", "/a.txt")).toBe("/home/u/dl/a.txt");
  });

  it("returns the name unchanged when there is no base", () => {
    expect(joinReceivePath("", "a.txt")).toBe("a.txt");
  });
});

describe("limitHistoryItems", () => {
  it("keeps the first N items and passes short lists through", () => {
    expect(limitHistoryItems([1, 2, 3], 2)).toEqual([1, 2]);
    const short = [1, 2];
    expect(limitHistoryItems(short, 5)).toBe(short);
  });
});
