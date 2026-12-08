import { describe, expect, it } from "vitest";
import { errorText } from "./errors";

describe("errorText", () => {
  it("is the message of whatever was thrown or rejected", () => {
    expect(errorText(new Error("disk full"))).toBe("disk full");
    // A backend error that did not pass through invokeCommand (an event, a test double).
    expect(errorText({ code: "io", message: "no such file" })).toBe("no such file");
    // Plugins still reject with plain strings.
    expect(errorText("Failed to deserialize store")).toBe("Failed to deserialize store");
    expect(errorText(undefined)).toBe("Unknown error");
    expect(errorText(42)).toBe("42");
  });
});
