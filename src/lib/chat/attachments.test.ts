import { describe, expect, it } from "vitest";
import { attachmentType } from "./attachments";

describe("attachmentType", () => {
  it("types only what the backend serves as media", () => {
    expect(attachmentType("a.PNG")).toBe("image");
    expect(attachmentType("a.mkv")).toBe("video");
    expect(attachmentType("logo.svg")).toBe("file");
    expect(attachmentType("clip.avi")).toBe("file");
  });
});
