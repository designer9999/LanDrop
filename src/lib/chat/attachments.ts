/** Build history attachments from outgoing selections and incoming batch details. */
import type { MessageAttachment, MessageEntry, SelectedFile, VoiceMeta } from "$lib/state/model";
import {
  fileNameFromPath,
  fileSizeStr,
  getReceivedFolderPath,
  isAudio,
  isImage,
  isVideo,
  limitHistoryItems,
} from "$lib/utils/file-utils";

/** A message lists at most this many attachments, and a folder this many of its files. */
const MAX_HISTORY_ITEMS = 100;

export function attachmentType(name: string): MessageAttachment["type"] {
  if (isImage(name)) return "image";
  if (isVideo(name)) return "video";
  if (isAudio(name)) return "audio";
  return "file";
}

/**
 * The voice metadata a send of this message carries: only a message whose one
 * attachment, and one sent file, is a voice note. Anything else is sent as
 * ordinary files (the backend refuses voice metadata for more than one).
 */
export function voiceOf(message: MessageEntry): VoiceMeta | undefined {
  const attachments = message.attachments ?? [];
  if (attachments.length !== 1 || (message.sendPaths?.length ?? 0) > 1) return undefined;
  const [only] = attachments;
  return only.type === "audio" ? only.voice : undefined;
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
    if (file.voice && attachment.type === "audio") attachment.voice = file.voice;
    return attachment;
  });
}

/**
 * Group received files: top-level folders become one folder attachment each.
 * `fileCount` is how many files the receive wrote; the details list only some
 * of a large batch. When they all belong to one folder, that folder counts
 * every file (its size stays that of the listed ones). `voice` is the
 * metadata of a received voice note, which is one audio file.
 */
export function attachmentsFromReceived(
  details: ReadonlyArray<{ name: string; path: string; size: number }>,
  fileCount = details.length,
  voice?: VoiceMeta,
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
  const [only] = attachments;
  if (voice && attachments.length === 1 && only.type === "audio") only.voice = voice;
  return attachments;
}
