import { describe, expect, it } from "vitest";
import { fileIcon, fileSummary } from "./file-icon";

describe("fileIcon", () => {
  it("gives a folder the folder icon whatever it is called", () => {
    expect(fileIcon("photos.zip", true)).toBe("folder");
  });

  it("goes by the extension, in any case", () => {
    expect(fileIcon("Q4-report.PDF")).toBe("picture_as_pdf");
    expect(fileIcon("raw-footage.zip")).toBe("folder_zip");
    expect(fileIcon("tokens.ts")).toBe("code");
    expect(fileIcon("voice.m4a")).toBe("audio_file");
    expect(fileIcon("C:\\Users\\Sam\\notes.md")).toBe("description");
  });

  it("falls back to a plain file", () => {
    expect(fileIcon("LICENSE")).toBe("draft");
    expect(fileIcon("data.unknownkind")).toBe("draft");
  });
});

describe("fileSummary", () => {
  it("names a file's size and kind", () => {
    expect(fileSummary("Q4-report.pdf", "2.4 MB")).toBe("2.4 MB · PDF");
    expect(fileSummary("LICENSE", "1.1 KB")).toBe("1.1 KB · File");
    expect(fileSummary("notes.md", undefined)).toBe("MD");
    expect(fileSummary("notes.md", "")).toBe("MD");
  });

  it("counts a folder's items", () => {
    expect(fileSummary("brand-assets", "312.5 MB", { fileCount: 48 })).toBe("48 items · 312.5 MB");
    expect(fileSummary("one", "1 KB", { fileCount: 1 })).toBe("1 item · 1 KB");
    expect(fileSummary("empty", undefined, {})).toBe("Folder");
  });
});
