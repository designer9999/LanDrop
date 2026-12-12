/**
 * The quick-send global shortcut: pressed anywhere, it queues the files
 * selected in the file manager (or copied) for the open conversation and
 * brings LanDrop to the front.
 */
import { getClipboardFiles } from "$lib/platform/clipboard";
import { getExplorerSelection, getFileInfo } from "$lib/platform/files";
import { setGlobalShortcut } from "$lib/platform/shortcuts";
import type { FileInfo } from "$lib/platform/types";
import { windowShow } from "$lib/platform/window";
import type { AppState } from "$lib/state/app-state.svelte";
import { errorText } from "$lib/utils/errors";

export interface QuickSendSources {
  explorerSelection: () => Promise<string[]>;
  clipboardFiles: () => Promise<string[]>;
  fileInfo: (path: string) => Promise<FileInfo | null>;
  showWindow: () => Promise<void>;
}

const platformSources: QuickSendSources = {
  explorerSelection: getExplorerSelection,
  clipboardFiles: getClipboardFiles,
  fileInfo: getFileInfo,
  showWindow: windowShow,
};

/** What the shortcut does. With nothing selected or copied it only shows the window. */
export async function quickSend(
  app: AppState,
  sources: QuickSendSources = platformSources,
): Promise<void> {
  // Capture before asking the OS. Either lookup may outlive a device switch.
  const target = app.activeDeviceId;
  await app.drafts.prepareAttachments(async () => {
    let paths = await sources.explorerSelection().catch(() => [] as string[]);
    if (paths.length === 0) paths = await sources.clipboardFiles().catch(() => [] as string[]);
    for (const path of paths) {
      app.drafts.addFile(target, path, await sources.fileInfo(path));
    }
  });
  await sources.showWindow();
}

/**
 * Register, change or release the shortcut to match the hotkey settings, and
 * record why when the system refuses it.
 */
export function syncQuickSendHotkey(
  app: AppState,
  notify: (message: string) => void,
  setShortcut: typeof setGlobalShortcut = setGlobalShortcut,
): Promise<void> {
  const { quickSend: key, enabled } = app.settings.hotkeys;
  const shortcut = enabled && key ? key : null;
  const stillCurrent = () =>
    app.settings.hotkeys.enabled === enabled && app.settings.hotkeys.quickSend === key;
  return setShortcut(shortcut, () => void quickSend(app)).then(
    () => {
      if (stillCurrent()) app.settings.hotkeyError = "";
    },
    (error) => {
      app.logs.add("warn", `Hotkey registration failed for ${shortcut}: ${errorText(error)}`);
      if (!stillCurrent()) return;
      app.settings.hotkeyError = `${shortcut} could not be registered: ${errorText(error)}`;
      // At startup the log and the settings page carry it; interrupt only
      // someone who is changing the shortcut right now.
      if (app.activeView === "settings") notify(`Couldn't register ${shortcut}`);
    },
  );
}

/**
 * Keep the system shortcut in step with the settings for the life of the
 * calling component. The platform layer applies changes one at a time and
 * releases the previous shortcut first; the settings field only commits a
 * complete, checked value.
 */
export function useQuickSendHotkey(app: AppState, notify: (message: string) => void): void {
  $effect(() => void syncQuickSendHotkey(app, notify));
}
