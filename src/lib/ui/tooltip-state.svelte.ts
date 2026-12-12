/**
 * Plain tooltips (Components/Tooltips.txt): a short label for an element
 * that has no visible text, shown on hover, keyboard focus or touch-and-hold.
 *
 *   <button {@attach tooltip("Edit")}>…</button>
 *
 * One tooltip exists at a time. Its element is created in <body> the first
 * time one is needed, so nothing has to be mounted by the app.
 */
import { mount } from "svelte";
import type { Attachment } from "svelte/attachments";
import { appValues, specValues } from "../design/tokens";
import Tooltip from "./Tooltip.svelte";
import type { Box } from "./tooltip-position";

class TooltipState {
  /** The tooltip on screen, with the box of the element it describes. */
  current = $state.raw<{ text: string; target: Box; node: HTMLElement } | null>(null);
}

export const tooltipState = new TooltipState();
export const TOOLTIP_ID = "app-tooltip";

/** Wait before a tooltip appears on hover, and how long a touch must be held. */
const SHOW_DELAY = appValues["tooltip-delay"].ms;
/** "Tooltips disappear after a 1.5 second delay when no other element is hovered." */
const LINGER = specValues["plain-tooltip-linger"].ms;

let hostMounted = false;
let owner: HTMLElement | null = null;
let showTimer: ReturnType<typeof setTimeout> | undefined;
let hideTimer: ReturnType<typeof setTimeout> | undefined;

function show(node: HTMLElement, text: string): void {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  if (!hostMounted) {
    hostMounted = true;
    mount(Tooltip, { target: document.body });
  }
  const { left, top, width, height } = node.getBoundingClientRect();
  owner = node;
  tooltipState.current = { text, node, target: { left, top, width, height } };
}

function hide(): void {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  owner = null;
  // Removing a focused reaction can dispatch blur during Svelte's render.
  // Wait until it finishes and leave any newer tooltip alone.
  queueMicrotask(() => {
    if (!owner) tooltipState.current = null;
  });
}

/**
 * Attach a tooltip to an element. `text` may be a function, read each time
 * the tooltip is about to show; nothing shows while it is empty.
 */
export function tooltip(text: string | (() => string | undefined)): Attachment<HTMLElement> {
  return (node) => {
    const read = () => (typeof text === "function" ? text() : text) ?? "";

    const showSoon = (delay: number) => {
      clearTimeout(showTimer);
      clearTimeout(hideTimer);
      showTimer = setTimeout(() => {
        const label = read();
        if (label && node.isConnected) show(node, label);
      }, delay);
    };
    const hideLater = () => {
      clearTimeout(showTimer);
      if (owner !== node) return;
      clearTimeout(hideTimer);
      hideTimer = setTimeout(hide, LINGER);
    };
    const hideNow = () => {
      clearTimeout(showTimer);
      if (owner === node) hide();
    };

    const onPointerEnter = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      // Moving from one target to the next swaps the tooltip without a wait.
      showSoon(tooltipState.current ? 0 : SHOW_DELAY);
    };
    const onPointerLeave = (event: PointerEvent) => {
      if (event.pointerType === "mouse") hideLater();
    };
    const onPointerDown = (event: PointerEvent) => {
      // A click acts on the element; the label has done its job. A touch
      // that stays down is a request for the label.
      if (event.pointerType === "touch") showSoon(SHOW_DELAY);
      else hideNow();
    };
    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerType === "touch") hideLater();
    };
    const onFocus = () => {
      if (node.matches(":focus-visible")) showSoon(0);
    };
    const onKeydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") hideNow();
    };

    node.addEventListener("pointerenter", onPointerEnter);
    node.addEventListener("pointerleave", onPointerLeave);
    node.addEventListener("pointerdown", onPointerDown);
    node.addEventListener("pointerup", onPointerUp);
    node.addEventListener("pointercancel", onPointerUp);
    node.addEventListener("focus", onFocus);
    node.addEventListener("blur", hideNow);
    node.addEventListener("keydown", onKeydown);
    return () => {
      node.removeEventListener("pointerenter", onPointerEnter);
      node.removeEventListener("pointerleave", onPointerLeave);
      node.removeEventListener("pointerdown", onPointerDown);
      node.removeEventListener("pointerup", onPointerUp);
      node.removeEventListener("pointercancel", onPointerUp);
      node.removeEventListener("focus", onFocus);
      node.removeEventListener("blur", hideNow);
      node.removeEventListener("keydown", onKeydown);
      hideNow();
    };
  };
}
