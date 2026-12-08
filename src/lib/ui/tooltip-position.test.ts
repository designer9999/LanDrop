import { describe, expect, it } from "vitest";
import { placeTooltip } from "./tooltip-position";

const viewport = { width: 800, height: 600 };
const size = { width: 80, height: 24 };

describe("placeTooltip", () => {
  it("centres the tooltip under its target", () => {
    const target = { left: 380, top: 100, width: 40, height: 40 };
    expect(placeTooltip(target, size, viewport, 4, 8)).toEqual({ left: 360, top: 144 });
  });

  it("goes above a target at the bottom of the window", () => {
    const target = { left: 380, top: 550, width: 40, height: 40 };
    expect(placeTooltip(target, size, viewport, 4, 8)).toEqual({ left: 360, top: 522 });
  });

  it("stays inside the window next to either edge", () => {
    const atLeft = { left: 0, top: 100, width: 40, height: 40 };
    expect(placeTooltip(atLeft, size, viewport, 4, 8).left).toBe(8);
    const atRight = { left: 770, top: 100, width: 30, height: 40 };
    expect(placeTooltip(atRight, size, viewport, 4, 8).left).toBe(712);
  });

  it("stays on screen for a target taller than the window", () => {
    const target = { left: 380, top: -20, width: 40, height: 640 };
    const { top } = placeTooltip(target, size, viewport, 4, 8);
    expect(top).toBeGreaterThanOrEqual(8);
    expect(top).toBeLessThanOrEqual(600 - 24 - 8);
  });
});
