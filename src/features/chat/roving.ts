/**
 * Keyboard movement in the message list. The list is one stop in the Tab
 * order: one message at a time can take focus, the arrow keys move from
 * message to message, and Tab walks through the controls of that one message
 * and then leaves the list instead of visiting every other message's links
 * and buttons. Pure, so the rules can be tested without a document.
 */

/** Keys that move between messages. */
export const ROVING_KEYS = ["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"] as const;
export type RovingKey = (typeof ROVING_KEYS)[number];

export function isRovingKey(key: string): key is RovingKey {
  return (ROVING_KEYS as readonly string[]).includes(key);
}

/** How many messages Page Up and Page Down move by. */
export const PAGE_STEP = 8;

/**
 * The message a key moves to, as an index into the list, or null when the
 * key moves nowhere (the list is empty, or focus is already at that end).
 */
export function rovingTarget(count: number, current: number, key: RovingKey): number | null {
  if (count <= 0) return null;
  const from = Math.min(Math.max(current, 0), count - 1);
  let to = from;
  if (key === "ArrowUp") to = from - 1;
  else if (key === "ArrowDown") to = from + 1;
  else if (key === "PageUp") to = from - PAGE_STEP;
  else if (key === "PageDown") to = from + PAGE_STEP;
  else if (key === "Home") to = 0;
  else if (key === "End") to = count - 1;
  to = Math.min(Math.max(to, 0), count - 1);
  return to === current ? null : to;
}

/**
 * Which message is the list's Tab stop: the one last focused while it is
 * still in the list, otherwise the newest.
 */
export function rovingStop(ids: readonly string[], remembered: string | null): string | null {
  if (remembered !== null && ids.includes(remembered)) return remembered;
  return ids.at(-1) ?? null;
}

/**
 * Where Tab goes from inside a message. `position` is the index of the
 * focused element among the message's own focusable elements (the bubble
 * first, then its controls) and `count` how many there are. "inside" leaves
 * the key to the browser; "before" and "after" mean focus must leave the
 * whole list in that direction.
 */
export function tabDestination(
  count: number,
  position: number,
  backward: boolean,
): "inside" | "before" | "after" {
  if (backward) return position <= 0 ? "before" : "inside";
  return position < 0 || position >= count - 1 ? "after" : "inside";
}
