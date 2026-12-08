import { describe, expect, it } from "vitest";
import { describeSendFailure } from "./delivery";

describe("describeSendFailure", () => {
  it("says that an unconfirmed message may or may not have arrived, and can be sent again", () => {
    const failure = describeSendFailure("Delivery was not confirmed");
    expect(failure.kind).toBe("unconfirmed");
    expect(failure.label).toBe("May or may not have arrived");
    expect(failure.detail).toContain("may or may not have arrived");
    expect(failure.retry).toContain("won't show twice");
  });

  it("tells a cancelled send from one that failed", () => {
    expect(describeSendFailure("Cancelled")).toMatchObject({
      kind: "cancelled",
      label: "Cancelled",
    });
    expect(describeSendFailure("connection refused")).toMatchObject({
      kind: "failed",
      label: "Not delivered",
    });
    expect(describeSendFailure(undefined).kind).toBe("failed");
  });
});
