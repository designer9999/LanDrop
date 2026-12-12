import { describe, expect, it } from "vitest";
import { transferSummary } from "./transfer-summary";

describe("transfer progress", () => {
  const progress = { bytes: 50, total: 100, files: 1, totalFiles: 3, rateBps: 25 };
  it("uses the final byte total while sending and includes file count and speed", () => {
    const summary = transferSummary(progress, true);
    expect(summary).toMatchObject({ label: "Sending 50%", value: 50, max: 100 });
    expect(summary.details).toContain("1/3 files");
    expect(summary.details).toContain("/s");
  });

  it("does not report a finished batch when the receiver only knows the first file size", () => {
    expect(transferSummary({ ...progress, total: 50 }, false)).toMatchObject({
      label: "Receiving 1/3 files",
      value: 1,
      max: 3,
    });
  });

  it("uses an indeterminate indicator for unknown single file sizes and caps overshoots", () => {
    expect(transferSummary({ ...progress, total: 0, totalFiles: 1 }, false).value).toBeUndefined();
    expect(transferSummary({ ...progress, bytes: 101 }, true).label).toBe("Sending 100%");
  });
});
