/** Build history attachments from outgoing selections and incoming batch details. */
import type { MessageAttachment, SelectedFile } from "$lib/state/model";
import {
  fileNameFromPath,
  fileSizeStr,
  getReceivedFolderPath,
  isImage,
  isVideo,
  limitHistoryItems,
} from "$lib/utils/file-utils";

export const MAX_HISTORY_ITEMS = 100;

export function attachmentType(name: string): MessageAttachment["type"] {
  if (isImage(name)) return "image";
  if (isVideo(name)) return "video";
  return "file";
}

/**
 * Clipboard image types `save_clipboard_image` stores under a matching
 * extension. It names everything else `.png`, video included, so other bytes
 * are not passed to it.
 */
const PASTE_BYTE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/bmp",
]);

export interface PastePlan<T> {
  /** Copied files to attach by path, each under its own name. */
  paths: string[];
  /** Clipboard images that exist only as bytes (screenshots, "Copy image"). */
  blobs: T[];
  /** Byte items that cannot be stored and have no file behind them. */
  rejected: number;
}

/**
 * Decide what a paste attaches. When the clipboard lists copied files, that
 * list is the whole paste: it names every file, media or not, and the byte
 * items beside it are the webview's own copies of those same files. Without
 * a file list, storable image bytes are saved and the rest is rejected.
 */
export function planPaste<T extends { type: string }>(
  byteItems: readonly T[],
  copiedPaths: readonly string[],
): PastePlan<T> {
  if (copiedPaths.length > 0) return { paths: [...copiedPaths], blobs: [], rejected: 0 };
  const blobs = byteItems.filter((item) => PASTE_BYTE_TYPES.has(item.type.toLowerCase()));
  return { paths: [], blobs, rejected: byteItems.length - blobs.length };
}

/** Attachments for an outgoing message, before anything is sent. */
export function attachmentsFromSelection(
  files: readonly SelectedFile[],
  historyPathFor: (path: string) => string = (path) => path,
): MessageAttachment[] {
  return limitHistoryItems([...files], MAX_HISTORY_ITEMS).map((file) => {
    const name = file.info?.name ?? fileNameFromPath(file.path, "file");
    const isFolder = file.info?.type === "folder";
    const attachment: MessageAttachment = {
      name,
      path: historyPathFor(file.path),
      size: file.info?.size_bytes ? fileSizeStr(file.info.size_bytes) : "",
      type: isFolder ? "folder" : attachmentType(name),
    };
    if (isFolder && file.info?.count) attachment.fileCount = file.info.count;
    return attachment;
  });
}

/** Group received files: top-level folders become one folder attachment each. */
export function attachmentsFromReceived(
  details: ReadonlyArray<{ name: string; path: string; size: number }>,
): MessageAttachment[] {
  const folders = new Map<string, Array<{ name: string; path: string; size: number }>>();
  const loose: Array<{ name: string; path: string; size: number }> = [];
  for (const detail of details) {
    const slash = detail.name.indexOf("/");
    if (slash > 0) {
      const folder = detail.name.slice(0, slash);
      const list = folders.get(folder) ?? [];
      list.push(detail);
      folders.set(folder, list);
    } else {
      loose.push(detail);
    }
  }

  const attachments: MessageAttachment[] = [];
  for (const [folder, entries] of folders) {
    const totalSize = entries.reduce((sum, entry) => sum + entry.size, 0);
    attachments.push({
      name: folder,
      path: getReceivedFolderPath(entries[0].path, entries[0].name),
      size: fileSizeStr(totalSize),
      type: "folder",
      fileCount: entries.length,
      children: limitHistoryItems(entries, MAX_HISTORY_ITEMS).map((entry) => ({
        name: entry.name,
        path: entry.path,
        size: fileSizeStr(entry.size),
        type: attachmentType(entry.name),
      })),
    });
  }
  for (const entry of loose) {
    attachments.push({
      name: entry.name,
      path: entry.path,
      size: fileSizeStr(entry.size),
      type: attachmentType(entry.name),
    });
  }
  return attachments;
}
