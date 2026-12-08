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

/** A message lists at most this many attachments, and a folder this many of its files. */
const MAX_HISTORY_ITEMS = 100;

export function attachmentType(name: string): MessageAttachment["type"] {
  if (isImage(name)) return "image";
  if (isVideo(name)) return "video";
  return "file";
}

/** Attachments for an outgoing message, before anything is sent. */
export function attachmentsFromSelection(files: readonly SelectedFile[]): MessageAttachment[] {
  return limitHistoryItems([...files], MAX_HISTORY_ITEMS).map((file) => {
    const name = file.info?.name ?? fileNameFromPath(file.path, "file");
    const isFolder = file.info?.type === "folder";
    const attachment: MessageAttachment = {
      name,
      path: file.path,
      size: file.info?.size_bytes ? fileSizeStr(file.info.size_bytes) : "",
      type: isFolder ? "folder" : attachmentType(name),
    };
    if (isFolder && file.info?.count) attachment.fileCount = file.info.count;
    return attachment;
  });
}

/**
 * Group received files: top-level folders become one folder attachment each.
 * `fileCount` is how many files the receive wrote; the details list only some
 * of a large batch. When they all belong to one folder, that folder counts
 * every file (its size stays that of the listed ones).
 */
export function attachmentsFromReceived(
  details: ReadonlyArray<{ name: string; path: string; size: number }>,
  fileCount = details.length,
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

  const onlyFolder = folders.size === 1 && loose.length === 0;
  const attachments: MessageAttachment[] = [];
  for (const [folder, entries] of folders) {
    const totalSize = entries.reduce((sum, entry) => sum + entry.size, 0);
    attachments.push({
      name: folder,
      path: getReceivedFolderPath(entries[0].path, entries[0].name),
      size: fileSizeStr(totalSize),
      type: "folder",
      fileCount: onlyFolder ? Math.max(fileCount, entries.length) : entries.length,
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
