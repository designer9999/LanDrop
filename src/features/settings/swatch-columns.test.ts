import { describe, expect, it } from "vitest";
import { appValues, specValues } from "$lib/design/tokens";
import { swatchColumns } from "./swatch-columns";

const SWATCH = appValues["swatch-size"].dp;
const TARGET = specValues["target-size"].dp;

/** Narrowest row of `columns` swatches whose 48dp targets do not overlap. */
const rowWidth = (columns: number) => columns * SWATCH + (columns - 1) * (TARGET - SWATCH);

describe("swatchColumns", () => {
  it("puts sixteen swatches in two rows of eight while their targets fit side by side", () => {
    expect(swatchColumns(rowWidth(8), 16)).toBe(8);
    expect(swatchColumns(432, 16)).toBe(8);
    expect(swatchColumns(Number.POSITIVE_INFINITY, 16)).toBe(8);
  });

  it("folds into four even rows of four where eight targets would overlap", () => {
    // The colour block at the narrowest window, 420px.
    expect(swatchColumns(356, 16)).toBe(4);
    expect(swatchColumns(rowWidth(8) - 1, 16)).toBe(4);
  });

  it("only ever uses a column count that leaves every row full", () => {
    for (let width = 40; width <= 480; width += 1) {
      const columns = swatchColumns(width, 12);
      expect(12 % columns).toBe(0);
      if (columns > 1) expect(rowWidth(columns)).toBeLessThanOrEqual(width);
    }
  });
});
