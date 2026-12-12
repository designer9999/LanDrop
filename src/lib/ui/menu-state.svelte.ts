/**
 * One app-wide M3 menu. Components describe items and an anchor point;
 * <ContextMenu /> (mounted once in App) renders, positions and dismisses it.
 */
import { appValues } from "../design/tokens";

/** An action, or with `selected` one choice of a selection menu. */
export interface MenuItem {
  kind: "item";
  label: string;
  icon?: string;
  /** Destructive action, shown in the error color. */
  danger?: boolean;
  disabled?: boolean;
  /**
   * Marks the item as the current choice of a selection menu. Leave it
   * undefined for an action; true or false makes the item a checkable one.
   */
  selected?: boolean;
  /** Secondary text shown at the trailing edge (e.g. a shortcut). */
  hint?: string;
  onselect: () => void;
}

/** A line between two groups of items. */
export interface MenuDivider {
  kind: "divider";
}

/** A row of emoji to react with; `selected` marks the one already given. */
export interface MenuReactions {
  kind: "reactions";
  reactions: string[];
  /** The full set can insert into a draft or react directly to a message. */
  palette?: "insert" | "react";
  selected?: string;
  onreact: (emoji: string) => void;
}

export type MenuEntry = MenuItem | MenuDivider | MenuReactions;

/** A divider entry: `[first, MENU_DIVIDER, second]`. */
export const MENU_DIVIDER: MenuDivider = { kind: "divider" };

export interface MenuRequest {
  x: number;
  y: number;
  entries: MenuEntry[];
  /** Which edge of the menu sits at `x`: its leading edge, or its trailing edge. */
  align: "start" | "end";
  /**
   * Distance from `y` back across whatever the menu hangs from, so a menu that
   * has to open upward ends above it. Zero for a point such as the cursor.
   */
  clearance: number;
  /** Element to return focus to when the menu closes. Plays no part in placement. */
  returnFocus: HTMLElement | null;
}

/** Gap between a button and the menu that hangs from it. */
const ANCHOR_GAP = appValues["menu-anchor-gap"].dp;
/** Closest a menu comes to the window edge. */
const WINDOW_INSET = appValues["window-inset"].dp;

class MenuState {
  current = $state<MenuRequest | null>(null);

  /** Open with the menu's top-left corner at a point (context menus). */
  open(x: number, y: number, entries: MenuEntry[], returnFocus?: HTMLElement | null) {
    this.current = {
      x,
      y,
      entries,
      align: "start",
      clearance: 0,
      returnFocus: returnFocus ?? null,
    };
  }

  /** Open below (or above, if needed) an element, aligned to its trailing edge. */
  openAt(anchor: HTMLElement, entries: MenuEntry[]) {
    const rect = anchor.getBoundingClientRect();
    this.current = {
      x: rect.right,
      y: rect.bottom + ANCHOR_GAP,
      entries,
      align: "end",
      clearance: rect.height + 2 * ANCHOR_GAP,
      returnFocus: anchor,
    };
  }

  close() {
    const focus = this.current?.returnFocus;
    this.current = null;
    focus?.focus?.();
  }
}

export const menu = new MenuState();

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

/**
 * Where a menu of `size` goes for a request: below its point when it fits,
 * otherwise above, and always inside the viewport. `origin` is the corner it
 * grows from, for transform-origin.
 */
export function placeMenu(
  request: Pick<MenuRequest, "x" | "y" | "align" | "clearance">,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = WINDOW_INSET,
): { left: number; top: number; origin: string } {
  const fromEnd = request.align === "end";
  const left = clamp(
    fromEnd ? request.x - size.width : request.x,
    margin,
    viewport.width - size.width - margin,
  );
  const below = request.y + size.height + margin <= viewport.height;
  const top = below
    ? // An anchor scrolled above the window (a bubble's edge) must not drag
      // the menu off the top.
      Math.max(request.y, margin)
    : clamp(
        request.y - request.clearance - size.height,
        margin,
        viewport.height - size.height - margin,
      );
  return { left, top, origin: `${below ? "top" : "bottom"} ${fromEnd ? "right" : "left"}` };
}
