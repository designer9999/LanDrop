/**
 * Android only: the file picker hands out content:// URIs, which Rust cannot
 * open as paths. The file-helper plugin (Kotlin) names them, opens files
 * through a FileProvider and exports to shared storage; the backend's
 * read_content_uri command reads their bytes.
 */
import { invokeCommand } from "./bridge";
import type { FileInfo, PreparedSendPath } from "./types";
import type { SelectedFile } from "$lib/state/model";

interface CameraItem {
  path: string;
  size: number;
  captured: boolean;
}

/** The native sheet owns camera, library permissions and streaming. Cancellation returns no items. */
export async function pickCameraMedia(): Promise<SelectedFile[]> {
  const { items } = await invokeCommand<{ items: CameraItem[] }>("plugin:file-helper|pickMedia");
  return items.map(({ path, size, captured }) => {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const extension = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
    return {
      path,
      info: { name, type: `.${extension}`, size_bytes: size },
      mediaSource: captured ? "capture" : "library",
    };
  });
}

export function isContentUri(path: string): boolean {
  return path.startsWith("content://");
}

/**
 * The bytes behind a content:// URI from the system picker. The backend reads
 * it with a command that accepts content:// URIs and nothing else, so the
 * webview needs no general file-read permission.
 */
export async function readContentUri(uri: string): Promise<Uint8Array<ArrayBuffer>> {
  // A raw response arrives as an ArrayBuffer, or as a number array where the
  // IPC cannot carry raw bytes.
  const data = await invokeCommand<ArrayBuffer | number[]>("read_content_uri", { uri });
  return data instanceof ArrayBuffer ? new Uint8Array(data) : Uint8Array.from(data);
}

/** The name Android's ContentResolver has for a URI; null when it cannot say. */
async function getContentFileName(uri: string): Promise<{ name: string; mimeType: string } | null> {
  try {
    return await invokeCommand<{ name: string; mimeType: string }>(
      "plugin:file-helper|getFileName",
      {
        uri,
      },
    );
  } catch {
    return null;
  }
}

/**
 * A name for a content URI the resolver could not name: its last segment when
 * that looks like a file name, otherwise one made from the kind of media the
 * URI mentions.
 */
export function fallbackContentName(uri: string, now: number = Date.now()): string {
  let decoded = uri;
  try {
    decoded = decodeURIComponent(uri);
  } catch {
    // Not percent-encoded as the standard has it: read it as it is.
  }
  const last = decoded.split("/").pop() ?? "";
  if (last.includes(".")) return last;
  if (decoded.includes("image")) return `IMG_${now}.jpg`;
  if (decoded.includes("video")) return `VID_${now}.mp4`;
  return `file_${now}`;
}

/** The file name to show and send for a content URI. */
export async function contentFileName(uri: string): Promise<string> {
  return (await getContentFileName(uri))?.name || fallbackContentName(uri);
}

/** What a draft shows for a picked content URI; its size is not known before it is read. */
export async function contentFileInfo(uri: string): Promise<FileInfo> {
  const name = await contentFileName(uri);
  const dot = name.lastIndexOf(".");
  const extension = dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
  return { name, size_bytes: 0, type: `.${extension}` };
}

/**
 * Copy every content URI of an outgoing batch into two real files: one to send
 * from, removed afterwards by cleanupSendCache, and a durable one for chat
 * history. Paths that are already files pass through unchanged.
 */
export async function prepareSendPaths(paths: string[]): Promise<PreparedSendPath[]> {
  const resolved: PreparedSendPath[] = [];
  for (const path of paths) {
    if (!isContentUri(path)) {
      resolved.push({ originalPath: path, sendPath: path, historyPath: path });
      continue;
    }
    try {
      const name = await contentFileName(path);
      const data = await readContentUri(path);
      // Raw request bodies: no JSON number arrays for large media.
      const headers = { "x-file-name": encodeURIComponent(name) };
      const sendPath = await invokeCommand<string>("save_temp_for_send", data, { headers });
      const historyPath = await invokeCommand<string>("save_history_file", data, { headers });
      resolved.push({ originalPath: path, sendPath, historyPath });
    } catch (error) {
      console.error("Failed to resolve content URI:", path, error);
      resolved.push({ originalPath: path, sendPath: path, historyPath: path });
    }
  }
  return resolved;
}

/** The temporary copies prepareSendPaths made for a batch: the paths that are sent from a copy. */
export function stagedSendPaths(prepared: readonly PreparedSendPath[]): string[] {
  return prepared
    .filter((file) => file.sendPath !== file.originalPath)
    .map((file) => file.sendPath);
}

/**
 * Remove the temporary send copies of one batch. Only these: another send in
 * flight keeps its own. Best effort.
 */
export async function cleanupSendCache(paths: readonly string[]): Promise<void> {
  if (paths.length === 0) return;
  await invokeCommand("cleanup_send_cache", { paths }).catch(() => {});
}

/** Open a file in another app through the FileProvider. */
export async function openWithFileProvider(path: string): Promise<void> {
  return invokeCommand("plugin:file-helper|openFile", { path });
}

/**
 * Save a received attachment to the device's shared storage. Android owns
 * scoped-storage export: the file is never materialized in JS and no broad
 * storage access is requested.
 */
export async function downloadFile(path: string): Promise<string> {
  const result = await invokeCommand<{ savedPath: string }>("plugin:file-helper|saveToDownloads", {
    path,
  });
  if (!result.savedPath) throw new Error("Android did not return a saved destination");
  return result.savedPath;
}
