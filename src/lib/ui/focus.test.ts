import { describe, expect, it } from "vitest";
import { trappedTabTarget } from "./focus";

describe("trappedTabTarget", () => {
  it("lets Tab move normally between elements inside the layer", () => {
    expect(trappedTabTarget(3, 0, false)).toBeNull();
    expect(trappedTabTarget(3, 1, false)).toBeNull();
    expect(trappedTabTarget(3, 2, true)).toBeNull();
  });

  it("wraps at both ends", () => {
    expect(trappedTabTarget(3, 2, false)).toBe(0);
    expect(trappedTabTarget(3, 0, true)).toBe(2);
  });

  it("brings focus back when it is outside the layer, wherever it was", () => {
    expect(trappedTabTarget(3, -1, false)).toBe(0);
    expect(trappedTabTarget(3, -1, true)).toBe(2);
  });

  it("has nowhere to send focus in a layer with nothing focusable", () => {
    expect(trappedTabTarget(0, -1, false)).toBeNull();
  });

  it("keeps focus on the only element of a one-element layer", () => {
    expect(trappedTabTarget(1, 0, false)).toBe(0);
    expect(trappedTabTarget(1, 0, true)).toBe(0);
  });
});
