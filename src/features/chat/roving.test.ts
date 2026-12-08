import { describe, expect, it } from "vitest";
import { isRovingKey, PAGE_STEP, rovingStop, rovingTarget, tabDestination } from "./roving";

describe("rovingTarget", () => {
  it("moves one message at a time with the arrows", () => {
    expect(rovingTarget(5, 2, "ArrowUp")).toBe(1);
    expect(rovingTarget(5, 2, "ArrowDown")).toBe(3);
  });

  it("stays put at either end", () => {
    expect(rovingTarget(5, 0, "ArrowUp")).toBeNull();
    expect(rovingTarget(5, 4, "ArrowDown")).toBeNull();
    expect(rovingTarget(5, 0, "Home")).toBeNull();
    expect(rovingTarget(5, 4, "End")).toBeNull();
  });

  it("jumps to the ends and by pages", () => {
    expect(rovingTarget(30, 12, "Home")).toBe(0);
    expect(rovingTarget(30, 12, "End")).toBe(29);
    expect(rovingTarget(30, 12, "PageUp")).toBe(12 - PAGE_STEP);
    expect(rovingTarget(30, 27, "PageDown")).toBe(29);
  });

  it("has nowhere to go in an empty list, and recovers from a stale position", () => {
    expect(rovingTarget(0, 0, "ArrowDown")).toBeNull();
    expect(rovingTarget(3, 9, "ArrowUp")).toBe(1);
    expect(rovingTarget(3, -1, "ArrowDown")).toBe(1);
  });
});

describe("rovingStop", () => {
  it("is the remembered message while it is in the list", () => {
    expect(rovingStop(["a", "b", "c"], "b")).toBe("b");
  });

  it("falls back to the newest message", () => {
    expect(rovingStop(["a", "b", "c"], null)).toBe("c");
    expect(rovingStop(["a", "b", "c"], "deleted")).toBe("c");
    expect(rovingStop([], "b")).toBeNull();
  });
});

describe("tabDestination", () => {
  it("lets Tab walk through one message's own controls", () => {
    expect(tabDestination(4, 0, false)).toBe("inside");
    expect(tabDestination(4, 2, false)).toBe("inside");
    expect(tabDestination(4, 3, true)).toBe("inside");
  });

  it("leaves the list from the last control, and backwards from the bubble", () => {
    expect(tabDestination(4, 3, false)).toBe("after");
    expect(tabDestination(1, 0, false)).toBe("after");
    expect(tabDestination(4, 0, true)).toBe("before");
  });

  it("leaves the list when focus is on nothing it knows", () => {
    expect(tabDestination(4, -1, false)).toBe("after");
    expect(tabDestination(4, -1, true)).toBe("before");
  });
});

describe("isRovingKey", () => {
  it("knows the keys that move between messages", () => {
    expect(isRovingKey("ArrowUp")).toBe(true);
    expect(isRovingKey("End")).toBe(true);
    expect(isRovingKey("Tab")).toBe(false);
    expect(isRovingKey("a")).toBe(false);
  });
});
