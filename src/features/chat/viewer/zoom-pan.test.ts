import { describe, expect, it } from "vitest";
import {
  KEY_STEP,
  MAX_SCALE,
  NO_ZOOM,
  WHEEL_STEP,
  canPan,
  panFrom,
  toggleZoom,
  zoomBy,
} from "./zoom-pan";

describe("zoomBy", () => {
  it("zooms in and out by the given factor", () => {
    const zoomed = zoomBy(NO_ZOOM, KEY_STEP);
    expect(zoomed.scale).toBe(1.25);
    expect(zoomBy(zoomed, 2).scale).toBe(2.5);
  });

  it("never goes below the fitted image or beyond the maximum", () => {
    expect(zoomBy(NO_ZOOM, 1 / WHEEL_STEP)).toBe(NO_ZOOM);
    expect(zoomBy({ scale: 5.5, x: 0, y: 0 }, 2).scale).toBe(MAX_SCALE);
  });

  it("keeps where the image was dragged to while it stays zoomed", () => {
    expect(zoomBy({ scale: 2, x: 30, y: -10 }, 1.5)).toEqual({ scale: 3, x: 30, y: -10 });
  });

  it("centres the image again when it is back to fitting", () => {
    expect(zoomBy({ scale: 1.1, x: 30, y: -10 }, 1 / KEY_STEP)).toEqual(NO_ZOOM);
  });
});

describe("toggleZoom", () => {
  it("zooms into a fitted image and fits a zoomed one", () => {
    const zoomed = toggleZoom(NO_ZOOM);
    expect(zoomed).toEqual({ scale: 2.5, x: 0, y: 0 });
    expect(toggleZoom({ ...zoomed, x: 40, y: 12 })).toEqual(NO_ZOOM);
  });
});

describe("panning", () => {
  it("is only possible while zoomed", () => {
    expect(canPan(NO_ZOOM)).toBe(false);
    expect(canPan({ scale: 1.2, x: 0, y: 0 })).toBe(true);
  });

  it("moves the image with the pointer, whatever the zoom", () => {
    const view = { scale: 2, x: 10, y: 10 };
    // 100 screen pixels are 50 image pixels at 2x.
    expect(panFrom(view, { x: 10, y: 10 }, 100, -40)).toEqual({ scale: 2, x: 60, y: -10 });
  });

  it("measures every move from where the drag began, so moves do not add up", () => {
    const start = { x: 0, y: 0 };
    let view = { scale: 4, x: 0, y: 0 };
    view = panFrom(view, start, 40, 0);
    view = panFrom(view, start, 80, 0);
    expect(view.x).toBe(20);
  });
});
