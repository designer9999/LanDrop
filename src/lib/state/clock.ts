/**
 * Wall-clock readings for the state modules. They live in a plain module
 * because a Date created inside a rune module reads as reactive state, which a
 * timestamp is not.
 */

/** The current time as stored on messages (ISO 8601, UTC). */
export function isoNow(): string {
  return new Date().toISOString();
}

/** The current local time of day as shown in the debug log ("14:05:09"). */
export function logTime(): string {
  return new Date().toLocaleTimeString("en-GB", { hour12: false });
}
