/** This window: its controls, the Mica backdrop, and files dragged onto it. */
import { onBackButtonPress } from "@tauri-apps/api/app";
import { invokeCommand } from "./bridge";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { applyTransparencyToDOM } from "$lib/theme/apply-theme";
import { getThemeState } from "$lib/theme/theme-store.svelte";
import type { UnlistenFn } from "./types";

export async function windowMinimize(): Promise<void> {
  await getCurrentWindow().minimize();
}

export async function windowToggleMaximize(): Promise<void> {
  await getCurrentWindow().toggleMaximize();
}

/** Closing hides the window; the app keeps running in the tray. */
export async function windowClose(): Promise<void> {
  await getCurrentWindow().hide();
}

export async function windowStartDrag(): Promise<void> {
  await getCurrentWindow().startDragging();
}

/** Bring the window back from the tray or the taskbar and focus it. */
export async function windowShow(): Promise<void> {
  const win = getCurrentWindow();
  await win.show();
  await win.unminimize();
  await win.setFocus();
}

async function setMica(enabled: boolean): Promise<void> {
  return invokeCommand("set_mica", { enabled });
}

/**
 * Turn the translucent window backdrop on or off. The page has to be
 * transparent for it to show, so the document is switched with it, at the
 * opacity chosen in Settings. Rejects when the window refuses the backdrop;
 * the page is then transparent over an opaque window.
 */
export function applyMica(enabled: boolean): Promise<void> {
  applyTransparencyToDOM(enabled, getThemeState().micaOpacity);
  return setMica(enabled);
}

/** Let Android handle Back normally as soon as we reach the root device list. */
export function onAndroidBack(handler: () => void) {
  const listener = onBackButtonPress(handler).catch(() => null);
  return () => void listener.then((subscription) => subscription?.unregister());
}

/** Files dragged from the system onto the window (desktop only). */
export async function onDragDrop(
  onDrop: (paths: string[]) => void,
  onOver?: () => void,
  onLeave?: () => void,
): Promise<UnlistenFn> {
  return getCurrentWebview().onDragDropEvent((event) => {
    if (event.payload.type === "over") {
      onOver?.();
    } else if (event.payload.type === "drop") {
      onDrop(event.payload.paths);
    } else if (event.payload.type === "leave") {
      onLeave?.();
    }
  });
}
