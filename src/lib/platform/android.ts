/**
 * Android only: the file picker hands out content:// URIs, which Rust cannot
 * open as paths. The file-helper plugin (Kotlin) names them, opens files
 * through a FileProvider and exports to shared storage; the backend's
 * read_content_uri command reads their bytes.
 */
import { invoke } from "@tauri-apps/api/core";
import type { FileInfo, PreparedSendPath } from "./types";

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
  const data = await invoke<ArrayBuffer | number[]>("read_content_uri", { uri });
  return data instanceof ArrayBuffer ? new Uint8Array(data) : Uint8Array.from(data);
}

/** The name Android's ContentResolver has for a URI; null when it cannot say. */
async function getContentFileName(uri: string): Promise<{ name: string; mimeType: string } | null> {
  try {
    return await invoke<{ name: string; mimeType: string }>("plugin:file-helper|getFileName", {
      uri,
    });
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
      const sendPath = await invoke<string>("save_temp_for_send", data, { headers });
      const historyPath = await invoke<string>("save_history_file", data, { headers });
      resolved.push({ originalPath: path, sendPath, historyPath });
    } catch (error) {
      console.error("Failed to resolve content URI:", path, error);
      resolved.push({ originalPath: path, sendPath: path, historyPath: path });
    }
  }
  return resolved;
}

/** Remove the temporary send copies prepareSendPaths made. Best effort. */
export async function cleanupSendCache(): Promise<void> {
  await invoke("cleanup_send_cache").catch(() => {});
}

/** Open a file in another app through the FileProvider. */
export async function openWithFileProvider(path: string): Promise<void> {
  return invoke("plugin:file-helper|openFile", { path });
}

/**
 * Save a received attachment to the device's shared storage. Android owns
 * scoped-storage export: the file is never materialized in JS and no broad
 * storage access is requested.
 */
export async function downloadFile(path: string): Promise<string> {
  const result = await invoke<{ savedPath: string }>("plugin:file-helper|saveToDownloads", {
    path,
  });
  if (!result.savedPath) throw new Error("Android did not return a saved destination");
  return result.savedPath;
}
