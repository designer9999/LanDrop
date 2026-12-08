import { describe, expect, it } from "vitest";
import { LOADING_SHAPES, shapePolygon } from "./loading-shapes";

function points(polygon: string): [number, number][] {
  return polygon
    .slice("polygon(".length, -1)
    .split(", ")
    .map((point) => point.split(" ").map((part) => Number.parseFloat(part)) as [number, number]);
}

describe("loading indicator shapes", () => {
  it("has the seven shapes the documentation asks for, all different", () => {
    expect(LOADING_SHAPES).toHaveLength(7);
    expect(new Set(LOADING_SHAPES).size).toBe(7);
  });

  it("draws every shape with the same number of points, so each can morph into the next", () => {
    const counts = LOADING_SHAPES.map((shape) => points(shape).length);
    expect(new Set(counts).size).toBe(1);
  });

  it("keeps every point inside the shape's box", () => {
    for (const shape of LOADING_SHAPES) {
      for (const [x, y] of points(shape)) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(100);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(100);
      }
    }
  });

  it("draws a circle when a shape has no lobes and no squash", () => {
    for (const [x, y] of points(shapePolygon({ lobes: 0, depth: 0, aspect: 1 }))) {
      expect(Math.hypot(x - 50, y - 50)).toBeCloseTo(50, 1);
    }
  });
});
