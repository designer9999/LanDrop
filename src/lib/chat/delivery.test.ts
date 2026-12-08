import { describe, expect, it } from "vitest";
import { BridgeError } from "$lib/platform/bridge";
import { describeSendFailure, sendFailureText } from "./delivery";

describe("sendFailureText", () => {
  it("stores the two failures that read differently as their fixed texts, by code", () => {
    expect(sendFailureText(new BridgeError("cancelled", "cancelled"))).toBe("Cancelled");
    expect(
      sendFailureText({ code: "delivery_unconfirmed", message: "Delivery was not confirmed" }),
    ).toBe("Delivery was not confirmed");
    expect(describeSendFailure(sendFailureText(new BridgeError("cancelled", "x"))).kind).toBe(
      "cancelled",
    );
  });

  it("stores any other failure as the backend worded it", () => {
    expect(sendFailureText(new BridgeError("timeout", "Timed out sending"))).toBe(
      "Timed out sending",
    );
    expect(sendFailureText(new Error("ipc"))).toBe("ipc");
    // Text alone is not a code.
    expect(sendFailureText("cancelled")).toBe("cancelled");
  });
});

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
