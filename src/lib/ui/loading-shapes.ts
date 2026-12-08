/**
 * The shapes the loading indicator morphs through.
 *
 * Components/Loading-Indicator.txt: "The active indicator is a looping shape
 * morph sequence composed of seven unique Material 3 shapes." The page does
 * not publish their geometry, so these seven are the app's own: rounded
 * outlines in the spirit of the Material shape library (soft burst, cookies,
 * a clover, an oval, a pentagon), each drawn with the same number of points
 * so that one can be interpolated into the next.
 */

/** Points per outline. The same for every shape, or they could not morph. */
const POINTS = 72;

interface ShapeSpec {
  /** Number of lobes around the outline; 0 for a plain ellipse. */
  lobes: number;
  /** How far the outline dips between lobes, as a share of the radius. */
  depth: number;
  /** Height over width; 1 for a shape as tall as it is wide. */
  aspect: number;
}

const SPECS: readonly ShapeSpec[] = [
  { lobes: 8, depth: 0.16, aspect: 1 }, // soft burst
  { lobes: 9, depth: 0.08, aspect: 1 }, // nine-sided cookie
  { lobes: 5, depth: 0.1, aspect: 1 }, // pentagon
  { lobes: 0, depth: 0, aspect: 0.72 }, // oval
  { lobes: 12, depth: 0.1, aspect: 1 }, // sunny
  { lobes: 4, depth: 0.2, aspect: 1 }, // four-sided cookie
  { lobes: 3, depth: 0.14, aspect: 1 }, // clover
];

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** One outline as a CSS `polygon()` in percentages of its box. */
export function shapePolygon({ lobes, depth, aspect }: ShapeSpec): string {
  const points: string[] = [];
  for (let index = 0; index < POINTS; index += 1) {
    const angle = (index / POINTS) * 2 * Math.PI;
    // The radius swings between 1 (a lobe's tip) and 1 - depth (between lobes).
    const radius = 1 - (depth * (1 - Math.cos(lobes * angle))) / 2;
    const x = 50 + 50 * radius * Math.sin(angle);
    const y = 50 - 50 * radius * aspect * Math.cos(angle);
    points.push(`${round(x)}% ${round(y)}%`);
  }
  return `polygon(${points.join(", ")})`;
}

export const LOADING_SHAPES: readonly string[] = SPECS.map(shapePolygon);

/** How far the indicator turns while it morphs from one shape to the next, in degrees. */
export const LOADING_TURN = 90;
