/** Pure helpers for the video tile. */

/** Format seconds as `m:ss`; non-finite/zero input renders as `0:00`. */
export function formatDuration(seconds: number): string {
  if (!seconds || !isFinite(seconds)) return "0:00";
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  return `${minutes}:${rest.toString().padStart(2, "0")}`;
}
