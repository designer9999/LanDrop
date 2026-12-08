import { describe, expect, it } from "vitest";
import { recordingInView } from "./voice-guard.svelte";

describe("recordingInView", () => {
  const app = { activeView: "transfer" as const, activeDeviceId: "laptop" };

  it("is in view only in its own open conversation, with the app on screen", () => {
    expect(recordingInView(app, "laptop", false)).toBe(true);
    expect(recordingInView(app, "phone", false)).toBe(false);
    expect(recordingInView({ ...app, activeDeviceId: null }, "laptop", false)).toBe(false);
    expect(recordingInView({ ...app, activeView: "settings" }, "laptop", false)).toBe(false);
    expect(recordingInView(app, "laptop", true)).toBe(false);
  });
});
