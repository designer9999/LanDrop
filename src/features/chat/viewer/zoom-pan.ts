/**
 * Zoom and pan of the image in the media viewer, as a value: every gesture
 * maps the current view to the next one. Offsets are in unscaled pixels.
 */
export interface ZoomPan {
  scale: number;
  x: number;
  y: number;
}

/** The image as it fits the stage. */
export const NO_ZOOM: ZoomPan = { scale: 1, x: 0, y: 0 };

export const MAX_SCALE = 6;
/** One notch of the mouse wheel. */
export const WHEEL_STEP = 1.15;
/** One press of + or -. */
export const KEY_STEP = 1.25;
const DOUBLE_CLICK_SCALE = 2.5;

/** Multiply the zoom, within 1 to MAX_SCALE. Back at 1 the image is centred again. */
export function zoomBy(view: ZoomPan, factor: number): ZoomPan {
  const scale = Math.min(MAX_SCALE, Math.max(1, view.scale * factor));
  return scale === 1 ? NO_ZOOM : { ...view, scale };
}

/** Double-click: zoom in on a fitted image, fit a zoomed one. */
export function toggleZoom(view: ZoomPan): ZoomPan {
  return view.scale > 1 ? NO_ZOOM : { ...NO_ZOOM, scale: DOUBLE_CLICK_SCALE };
}

/** Whether the image can be dragged around (only a zoomed one can). */
export function canPan(view: ZoomPan): boolean {
  return view.scale > 1;
}

/**
 * The view after the pointer moved (dx, dy) screen pixels since a drag began
 * at offsets `start`. The image follows the pointer at any zoom.
 */
export function panFrom(
  view: ZoomPan,
  start: { x: number; y: number },
  dx: number,
  dy: number,
): ZoomPan {
  return { ...view, x: start.x + dx / view.scale, y: start.y + dy / view.scale };
}
