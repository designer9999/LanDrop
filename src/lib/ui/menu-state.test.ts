import { describe, expect, it, vi } from "vitest";
import { menu, placeMenu } from "./menu-state.svelte";

const viewport = { width: 1000, height: 800 };
const size = { width: 220, height: 300 };

function anchorAt(rect: { left: number; top: number; width: number; height: number }) {
  return {
    focus: vi.fn(),
    getBoundingClientRect: () => ({
      ...rect,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
    }),
  } as unknown as HTMLElement;
}

describe("menu requests", () => {
  it("opens a context menu at a point, whatever gets focus back afterwards", () => {
    const bubble = anchorAt({ left: 0, top: 0, width: 300, height: 60 });
    menu.open(320, 240, [], bubble);
    expect(menu.current).toMatchObject({ x: 320, y: 240, align: "start", clearance: 0 });
    menu.close();
    expect(bubble.focus).toHaveBeenCalledOnce();
    expect(menu.current).toBeNull();
  });

  it("hangs a button's menu from the button's trailing edge", () => {
    const button = anchorAt({ left: 400, top: 100, width: 40, height: 40 });
    menu.openAt(button, []);
    expect(menu.current).toMatchObject({ x: 440, y: 144, align: "end", clearance: 48 });
    menu.close();
    expect(button.focus).toHaveBeenCalledOnce();
  });
});

describe("placeMenu", () => {
  it("puts a context menu's top-left corner at the cursor", () => {
    const at = { x: 300, y: 200, align: "start", clearance: 0 } as const;
    expect(placeMenu(at, size, viewport)).toEqual({ left: 300, top: 200, origin: "top left" });
  });

  it("keeps a menu inside the window when its anchor is scrolled above it", () => {
    // The keyboard menu key opens at the focused bubble's edge, which can lie
    // above the visible list; the menu must not start above the window.
    const at = { x: 300, y: -52, align: "start", clearance: 0 } as const;
    expect(placeMenu(at, size, viewport, 8)).toEqual({ left: 300, top: 8, origin: "top left" });
  });

  it("opens upward from the cursor when there is no room below", () => {
    const at = { x: 300, y: 700, align: "start", clearance: 0 } as const;
    expect(placeMenu(at, size, viewport)).toEqual({ left: 300, top: 400, origin: "bottom left" });
  });

  it("slides sideways to stay inside the window", () => {
    const at = { x: 950, y: 200, align: "start", clearance: 0 } as const;
    expect(placeMenu(at, size, viewport).left).toBe(772);
    const leading = { x: 100, y: 200, align: "end", clearance: 48 } as const;
    expect(placeMenu(leading, size, viewport).left).toBe(8);
  });

  it("aligns a button's menu to the button's trailing edge", () => {
    const at = { x: 500, y: 144, align: "end", clearance: 48 } as const;
    expect(placeMenu(at, size, viewport)).toEqual({ left: 280, top: 144, origin: "top right" });
  });

  it("clears the button when its menu has to open upward", () => {
    // Button from y=700 to y=740, menu asked for 4 px below it.
    const at = { x: 500, y: 744, align: "end", clearance: 48 } as const;
    expect(placeMenu(at, size, viewport)).toEqual({
      left: 280,
      top: 396,
      origin: "bottom right",
    });
  });

  it("keeps a menu taller than the space on either side inside the window", () => {
    const short = { width: 1000, height: 300 };
    const tall = { width: 220, height: 284 };
    const at = { x: 300, y: 200, align: "start", clearance: 0 } as const;
    expect(placeMenu(at, tall, short).top).toBe(8);
  });
});
