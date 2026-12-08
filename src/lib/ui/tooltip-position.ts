/** Where a plain tooltip goes. No dependencies, so it can be tested alone. */

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Centred under its target when there is room, otherwise above it, and
 * always at least `inset` from the window edge.
 */
export function placeTooltip(
  target: Box,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  gap: number,
  inset: number,
): { left: number; top: number } {
  const centered = target.left + target.width / 2 - size.width / 2;
  const left = Math.max(inset, Math.min(centered, viewport.width - size.width - inset));
  const below = target.top + target.height + gap;
  const fitsBelow = below + size.height + inset <= viewport.height;
  const above = target.top - gap - size.height;
  const top = fitsBelow || above < inset ? below : above;
  return { left, top: Math.max(inset, Math.min(top, viewport.height - size.height - inset)) };
}
