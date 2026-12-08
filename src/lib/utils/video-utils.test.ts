import { describe, expect, it } from "vitest";
import { formatDuration } from "./video-utils";

describe("formatDuration", () => {
  it("pads seconds and rolls over minutes", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(9)).toBe("0:09");
    expect(formatDuration(59.9)).toBe("0:59");
    expect(formatDuration(60)).toBe("1:00");
    expect(formatDuration(605)).toBe("10:05");
  });

  it("renders a placeholder for unknown durations", () => {
    expect(formatDuration(NaN)).toBe("0:00");
    expect(formatDuration(Infinity)).toBe("0:00");
  });
});
