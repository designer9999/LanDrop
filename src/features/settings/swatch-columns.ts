/**
 * How many swatches a row of the colour picker holds. Each swatch has a
 * 48dp target around it (specValues "target-size"), and targets must not
 * overlap; rows stay even, so the count is one that divides the swatches
 * into full rows: two rows of eight where they fit, else four of four.
 */
import { appValues, specValues } from "$lib/design/tokens";

/** Widest row: eight swatches, as on a wide window. */
const MAX_COLUMNS = 8;

export function swatchColumns(available: number, count: number): number {
  const swatch = appValues["swatch-size"].dp;
  // Between two swatches, room for the parts of their targets that stick out.
  const gap = specValues["target-size"].dp - swatch;
  for (let columns = Math.min(MAX_COLUMNS, count); columns > 1; columns -= 1) {
    if (count % columns !== 0) continue;
    if (columns * swatch + (columns - 1) * gap <= available) return columns;
  }
  return 1;
}
