/**
 * Pictures and a clip for the demo conversations. The pictures are drawn as
 * SVG here, so the repository holds no photographs; the clip is a four-second
 * colour gradient. Each has a made-up path on a made-up disk, and the demo
 * backend serves the content for that path.
 */
import clipUrl from "./clip.mp4?url";

interface Picture {
  width: number;
  height: number;
  /** Top and bottom of the sky. */
  sky: [string, string];
  /** Colour and position of the sun or moon, in shares of the picture. */
  sun: { color: string; x: number; y: number; r: number };
  /** Ridges from the farthest to the nearest. */
  ridges: string[];
}

/** A ridge line across the picture: a few peaks joined by curves, filled down to the bottom edge. */
function ridge(width: number, height: number, level: number, index: number): string {
  const peaks = 4 + (index % 3);
  const step = width / peaks;
  const base = height * level;
  let path = `M0 ${height} L0 ${base}`;
  for (let peak = 0; peak < peaks; peak += 1) {
    // Deterministic unevenness: no two ridges, and no two peaks, line up.
    const lift = height * (0.05 + (((peak * 7 + index * 5) % 9) / 9) * 0.12);
    const x = step * (peak + 0.5);
    path += ` Q${x - step / 4} ${base - lift} ${x} ${base - lift * 0.6}`;
    path += ` T${step * (peak + 1)} ${base}`;
  }
  return `${path} L${width} ${height} Z`;
}

function picture({ width, height, sky, sun, ridges }: Picture): string {
  const levels = ridges.map((_, index) => 0.52 + (index * 0.4) / Math.max(1, ridges.length));
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">` +
    `<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0" stop-color="${sky[0]}"/><stop offset="1" stop-color="${sky[1]}"/>` +
    `</linearGradient></defs>` +
    `<rect width="${width}" height="${height}" fill="url(#s)"/>` +
    `<circle cx="${width * sun.x}" cy="${height * sun.y}" r="${Math.min(width, height) * sun.r}" fill="${sun.color}"/>` +
    ridges
      .map(
        (fill, index) => `<path d="${ridge(width, height, levels[index], index)}" fill="${fill}"/>`,
      )
      .join("") +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const FOLDER = "C:\\Users\\Sam\\Pictures\\LanDrop";

/** Demo media by path. The extension decides how the app treats each one. */
export const DEMO_MEDIA: Readonly<Record<string, string>> = {
  [`${FOLDER}\\sunset-ridge.jpg`]: picture({
    width: 1600,
    height: 1200,
    sky: ["#2b1055", "#f7797d"],
    sun: { color: "#fbd786", x: 0.68, y: 0.44, r: 0.11 },
    ridges: ["#8e3b6e", "#5b2a5e", "#2f1745", "#170b2b"],
  }),
  [`${FOLDER}\\morning-lake.jpg`]: picture({
    width: 1600,
    height: 1000,
    sky: ["#8ec5fc", "#e0c3fc"],
    sun: { color: "#fff6d6", x: 0.3, y: 0.34, r: 0.07 },
    ridges: ["#7d9fd1", "#56779f", "#34506f", "#1d3349"],
  }),
  [`${FOLDER}\\pine-trail.jpg`]: picture({
    width: 1200,
    height: 1600,
    sky: ["#d9f0c2", "#8fd3a8"],
    sun: { color: "#fdfbe4", x: 0.72, y: 0.2, r: 0.09 },
    ridges: ["#5fa37a", "#3d7d5c", "#245841", "#123628"],
  }),
  [`${FOLDER}\\dunes.jpg`]: picture({
    width: 1400,
    height: 1400,
    sky: ["#fceabb", "#f8b500"],
    sun: { color: "#fffaf0", x: 0.5, y: 0.3, r: 0.1 },
    ridges: ["#e09f3e", "#c47f2c", "#9e5f1f", "#6f3f14"],
  }),
  [`${FOLDER}\\night-pass.jpg`]: picture({
    width: 1600,
    height: 900,
    sky: ["#0f2027", "#2c5364"],
    sun: { color: "#e8f1f5", x: 0.8, y: 0.24, r: 0.06 },
    ridges: ["#28475a", "#1c3442", "#11222c", "#081318"],
  }),
  [`${FOLDER}\\coral-coast.jpg`]: picture({
    width: 1500,
    height: 1100,
    sky: ["#ff9a8b", "#ffd3a5"],
    sun: { color: "#fff3e0", x: 0.2, y: 0.4, r: 0.08 },
    ridges: ["#e2725b", "#b9503f", "#7f3028", "#4a1a16"],
  }),
  [`${FOLDER}\\harbour-timelapse.mp4`]: clipUrl,
};

export const DEMO_PICTURES = Object.keys(DEMO_MEDIA).filter((path) => path.endsWith(".jpg"));
export const DEMO_CLIP = `${FOLDER}\\harbour-timelapse.mp4`;
