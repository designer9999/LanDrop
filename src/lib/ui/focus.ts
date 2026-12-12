/** Focus helpers shared by the layers that take focus: overlays and menus. */

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
  "[contenteditable]:not([contenteditable='false'])",
].join(", ");

/** The elements inside `root` that Tab can reach, in document order. */
export function focusableWithin(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (element) =>
      element.tabIndex >= 0 && !element.closest("[inert]") && element.getClientRects().length > 0,
  );
}

/**
 * Where Tab goes next when focus must stay inside a list of elements:
 * forward from the last one wraps to the first, backward from the first
 * wraps to the last, and focus that has escaped the list is brought back.
 * Returns the index to focus, or null when the browser's own Tab is right.
 */
export function trappedTabTarget(count: number, current: number, backward: boolean): number | null {
  if (count === 0) return null;
  if (current === -1) return backward ? count - 1 : 0;
  if (backward && current === 0) return count - 1;
  if (!backward && current === count - 1) return 0;
  return null;
}
