/** Files on this device: what they are, previews, opening them, pickers, history copies. */
import { invokeCommand } from "./bridge";
import { downloadDir, homeDir } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import { contentFileInfo, isContentUri, openWithFileProvider } from "./android";
import { IS_MOBILE } from "./platform";
import type { FileInfo, FilePreview } from "./types";

/** Null when the path does not exist or cannot be read. */
export async function getFileInfo(path: string): Promise<FileInfo | null> {
  try {
    return await invokeCommand<FileInfo>("get_file_info", { path });
  } catch {
    return null;
  }
}

/**
 * What is known about a path the user picked, dropped or pasted, before it is
 * sent. Android pickers hand out content:// URIs, which cannot be inspected
 * like a file: those are described by their name alone.
 */
export async function describePickedFile(path: string): Promise<FileInfo | null> {
  if (IS_MOBILE && isContentUri(path)) return contentFileInfo(path);
  return getFileInfo(path);
}

export async function readFilePreview(path: string, maxLines?: number): Promise<FilePreview> {
  return invokeCommand<FilePreview>("read_file_preview", { path, maxLines });
}

/** Open a desktop folder, or send a mobile file to the system viewer. */
export async function openFile(path: string): Promise<void> {
  if (IS_MOBILE) return openWithFileProvider(path);
  return invokeCommand("open_file", { path });
}

/** Match the receiver's Downloads fallback when XDG has no download directory. */
export async function openReceiveFolder(override?: string): Promise<void> {
  const folder =
    override?.trim() || (await downloadDir().catch(async () => (await homeDir()) + "/Downloads"));
  await openFile(folder);
}

export async function showInExplorer(path: string): Promise<boolean> {
  return invokeCommand<boolean>("show_in_explorer", { path });
}

export async function openUrl(url: string): Promise<void> {
  return invokeCommand("open_url", { url });
}

/** Open an http(s) link from a chat message in the default browser. */
export async function openChatLink(url: string): Promise<void> {
  return invokeCommand("open_chat_link", { url });
}

/** Files selected in the foreground file manager window (the quick-send hotkey). */
export async function getExplorerSelection(): Promise<string[]> {
  return invokeCommand<string[]>("get_explorer_selection");
}

/**
 * Delete app-owned copies of sent media, and voice notes, that no message
 * shows any more. Best effort: the backend only ever deletes inside its own
 * media-history and voice-note folders, never in Downloads or Pictures.
 */
export async function deleteHistoryFiles(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  try {
    await invokeCommand("delete_history_files", { paths });
  } catch {
    // Nothing to do about it; the copy stays until the next cleanup.
  }
}

/**
 * Keep a recorded voice note: the backend writes it to its voice-note folder
 * and returns the path. `mime` is the recorder's type, which names the file.
 */
export async function saveVoiceNote(data: Blob, mime: string): Promise<string> {
  const bytes = new Uint8Array(await data.arrayBuffer());
  return invokeCommand<string>("save_voice_note", bytes, { headers: { "x-mime": mime } });
}

async function pick(options: { multiple: boolean; directory: boolean }): Promise<string[] | null> {
  const result = await open(options);
  if (!result) return null;
  return Array.isArray(result) ? result : [result];
}

export async function pickFiles(): Promise<string[] | null> {
  return pick({ multiple: true, directory: false });
}

export async function pickFolder(): Promise<string[] | null> {
  return pick({ multiple: false, directory: true });
}

export async function pickSaveFolder(): Promise<string | null> {
  return (await pick({ multiple: false, directory: true }))?.[0] ?? null;
}
