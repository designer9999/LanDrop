import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { writeImage, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { canThumbnail, mediaMimeFromName } from "$lib/utils/file-utils";
import { BlobUrlCache, BLOB_CACHE_BUDGET_BYTES } from "./video-cache";

export interface StatusResponse {
  ok: boolean;
  app_version: string;
  local_ip: string;
}

export interface FileInfo {
  name: string;
  /** Raw byte count — format with fileSizeStr at render time. */
  size_bytes: number;
  type: string;
  count?: number;
}

export interface PreparedSendPath {
  originalPath: string;
  sendPath: string;
  historyPath: string;
}

export interface DeviceIdentity {
  id: string;
  alias: string;
  device_type: string;
}

export interface PlatformInfo {
  os: string;
  is_wayland: boolean;
  supports_global_hotkeys: boolean;
  supports_window_state_persistence: boolean;
}

export async function getPlatformInfo(): Promise<PlatformInfo> {
  return invoke<PlatformInfo>("get_platform_info");
}

export interface ReceiveFolderSettings {
  default_out_folder: string;
  peer_folders: Record<string, string>;
  sort_by_date: boolean;
}

export interface DiscoveredPeer {
  id: string;
  alias: string;
  device_type: string;
  ip: string;
  port: number;
  network?: "lan" | "tailscale";
  lan_ip?: string | null;
  tailscale_ip?: string | null;
  /** Protocol capabilities ("ack", "chat2"); empty for LanDrop 1.8 peers. */
  caps?: string[];
}

/** delivered: the peer confirmed it; sent: written, but the peer cannot confirm (1.8 peers). */
export interface SendOutcome {
  status: "delivered" | "sent" | "unsupported";
}

export type ChatEventPayload =
  | { kind: "edit"; id: string; text: string }
  | { kind: "delete"; id: string }
  | { kind: "react"; id: string; emoji: string | null };

export interface TailscaleStatus {
  state: "available" | "unavailable" | "stopped";
  message: string;
}

export async function onTailscaleStatus(
  cb: (status: TailscaleStatus) => void,
): Promise<() => void> {
  return listen<TailscaleStatus>("tailscale_status", (event) => cb(event.payload));
}

export async function getStatus(): Promise<StatusResponse> {
  return invoke<StatusResponse>("get_status");
}

// ── LAN Service (zero-config mDNS) ──

export async function startLanService(): Promise<void> {
  return invoke("start_lan_service");
}

export async function refreshLanDiscovery(): Promise<void> {
  return invoke("refresh_lan_discovery");
}

export interface SendOptions {
  peerIp?: string;
  messageId?: string;
  replyTo?: string;
  replyPreview?: string;
}

export async function lanSendText(
  peerId: string,
  text: string,
  options: SendOptions = {},
): Promise<SendOutcome> {
  return invoke<SendOutcome>("lan_send_text", {
    peerId,
    text,
    peerIp: options.peerIp,
    messageId: options.messageId,
    replyTo: options.replyTo,
    replyPreview: options.replyPreview,
  });
}

export async function lanSendFiles(
  peerId: string,
  paths: string[],
  options: SendOptions = {},
  onPrepared?: (files: PreparedSendPath[]) => void,
): Promise<SendOutcome> {
  // On Android, resolve content:// URIs to real files before sending
  const mobile = isMobile();
  const prepared = mobile
    ? await prepareSendPaths(paths)
    : paths.map((path) => ({ originalPath: path, sendPath: path, historyPath: path }));
  onPrepared?.(prepared);

  try {
    return await invoke<SendOutcome>("lan_send_files", {
      peerId,
      paths: prepared.map((file) => file.sendPath),
      peerIp: options.peerIp,
      messageId: options.messageId,
      replyTo: options.replyTo,
      replyPreview: options.replyPreview,
    });
  } finally {
    // Always remove temporary Android send copies, including after failed sends.
    if (mobile) await invoke("cleanup_send_cache").catch(() => {});
  }
}

export async function lanSendChatEvent(
  peerId: string,
  event: ChatEventPayload,
  peerIp?: string,
): Promise<SendOutcome> {
  return invoke<SendOutcome>("lan_send_chat_event", { peerId, event, peerIp });
}

/** Cancel an in-flight file send; the pending lanSendFiles call rejects with "cancelled". */
export async function lanCancelTransfer(messageId: string): Promise<boolean> {
  return invoke<boolean>("lan_cancel_transfer", { messageId });
}

export async function setDefaultOutFolder(folder: string): Promise<void> {
  return invoke("set_default_out_folder", { folder });
}

export async function setPeerOutFolder(peerId: string, folder: string): Promise<void> {
  return invoke("set_peer_out_folder", { peerId, folder });
}

export async function getReceiveFolderSettings(): Promise<ReceiveFolderSettings> {
  return invoke<ReceiveFolderSettings>("get_receive_folder_settings");
}

export async function setReceiveSortByDate(enabled: boolean): Promise<void> {
  return invoke("set_receive_sort_by_date", { enabled });
}

export async function setDeviceAlias(alias: string): Promise<string> {
  return invoke<string>("set_device_alias", { alias });
}

export async function getDeviceIdentity(): Promise<DeviceIdentity> {
  return invoke<DeviceIdentity>("get_device_identity");
}

// ── File operations ──

export async function getFileInfo(path: string): Promise<FileInfo | null> {
  try {
    return await invoke<FileInfo>("get_file_info", { path });
  } catch {
    return null;
  }
}

export async function showInExplorer(path: string): Promise<boolean> {
  return invoke<boolean>("show_in_explorer", { path });
}

export async function openFile(path: string): Promise<void> {
  if (isMobile()) {
    // Use Kotlin plugin with FileProvider for proper Android file sharing
    return invoke("plugin:file-helper|openFile", { path });
  }
  return invoke("open_file", { path });
}

export async function openUrl(url: string): Promise<void> {
  return invoke("open_url", { url });
}

export interface FirewallStatus {
  supported: boolean;
  configured: boolean;
}

/** Whether LanDrop's LAN + Tailscale inbound firewall rule exists (Windows). */
export async function firewallStatus(): Promise<FirewallStatus> {
  return invoke<FirewallStatus>("firewall_status");
}

/** Ask Windows (UAC prompt) to allow LanDrop on LAN and Tailscale. Rejects with "cancelled". */
export async function allowThroughFirewall(): Promise<void> {
  return invoke("allow_through_firewall");
}

/** Open an http(s) link from a chat message in the default browser. */
export async function openChatLink(url: string): Promise<void> {
  return invoke("open_chat_link", { url });
}

/**
 * Save a received attachment to the device's shared storage (Android only).
 * Android owns scoped-storage export: the file is never materialized in JS and
 * no broad storage access is requested.
 */
export async function downloadFile(path: string): Promise<string> {
  const result = await invoke<{ savedPath: string }>("plugin:file-helper|saveToDownloads", {
    path,
  });
  if (!result.savedPath) throw new Error("Android did not return a saved destination");
  return result.savedPath;
}

export async function deleteHistoryFiles(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  try {
    await invoke("delete_history_files", { paths });
  } catch {
    // Best-effort cleanup. Real Downloads/Pictures files are never targeted.
  }
}

export async function getContentFileName(
  uri: string,
): Promise<{ name: string; mimeType: string } | null> {
  try {
    return await invoke<{ name: string; mimeType: string }>("plugin:file-helper|getFileName", {
      uri,
    });
  } catch {
    return null;
  }
}

export function isMobile(): boolean {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

// ── Media ──
// Filesystem media is served straight from disk by the asset protocol once
// Rust has added that exact file to the scope; video gets HTTP range requests
// instead of being copied whole into a Blob. Android content:// URIs, which
// the asset protocol cannot read, are copied into Blob URLs held by a
// reference-counted, byte-budgeted cache. Hand every URL from getMediaUrl or
// getThumbnail back to releaseMediaUrl once its tile or viewer is done with it.

/** What a caller knows about a media file, for typing a content:// copy. */
export interface MediaHint {
  /** Display name; content:// URIs rarely carry an extension themselves. */
  name?: string;
  kind?: "image" | "video";
}

const allowedMedia = new Map<string, Promise<boolean>>();
let pendingAllow: { paths: string[]; resolve: (allowed: Set<string>) => void } | null = null;
let batchPromise: Promise<Set<string>> | null = null;

/** Batch scope requests made in the same tick into one IPC call. */
function requestMediaScope(path: string): Promise<boolean> {
  const cached = allowedMedia.get(path);
  if (cached) return cached;
  if (!pendingAllow) {
    let resolve!: (allowed: Set<string>) => void;
    const batch = new Promise<Set<string>>((r) => (resolve = r));
    pendingAllow = { paths: [], resolve };
    const current = pendingAllow;
    queueMicrotask(() => {
      pendingAllow = null;
      invoke<string[]>("allow_media_paths", { paths: current.paths })
        .then((allowed) => current.resolve(new Set(allowed)))
        .catch(() => current.resolve(new Set()));
    });
    batchPromise = batch;
  }
  pendingAllow.paths.push(path);
  const result = batchPromise!.then((allowed) => allowed.has(path));
  allowedMedia.set(path, result);
  result.then((ok) => {
    if (!ok) allowedMedia.delete(path);
  });
  return result;
}

const contentBlobs = new BlobUrlCache(BLOB_CACHE_BUDGET_BYTES, (url) => {
  try {
    URL.revokeObjectURL(url);
  } catch {
    /* ignore */
  }
});
const pendingContentReads = new Map<string, Promise<string | null>>();

/** Blob URL for an Android content:// URI; the caller holds one cache reference. */
async function contentMediaUrl(uri: string, hint: MediaHint): Promise<string | null> {
  const cached = contentBlobs.acquire(uri);
  if (cached) return cached;

  const pending = pendingContentReads.get(uri);
  if (pending) {
    // Share the read in flight, then take our own reference. If the first
    // consumer already released it and it was evicted, read it again.
    const url = await pending;
    return url ? (contentBlobs.acquire(uri) ?? contentMediaUrl(uri, hint)) : null;
  }

  const read = (async () => {
    try {
      // The fs plugin is the only reader that understands content:// URIs.
      const { readFile } = await import("@tauri-apps/plugin-fs");
      const data = await readFile(uri);
      const blob = new Blob([data], { type: mediaMimeFromName(hint.name || uri, hint.kind) });
      const url = URL.createObjectURL(blob);
      contentBlobs.insert(uri, url, blob.size);
      return url;
    } catch {
      return null;
    } finally {
      pendingContentReads.delete(uri);
    }
  })();
  pendingContentReads.set(uri, read);
  return read;
}

/** Full-resolution URL for an image or video (null if not displayable). */
export async function getMediaUrl(path: string, hint: MediaHint = {}): Promise<string | null> {
  if (!path) return null;
  if (path.startsWith("content://")) return contentMediaUrl(path, hint);
  return (await requestMediaScope(path)) ? convertFileSrc(path) : null;
}

const thumbnailUrls = new Map<string, Promise<string | null>>();

/** Small cached JPEG for lists and bubbles; generated once by Rust, reused after. */
export function getThumbnail(
  path: string,
  maxPx = 320,
  hint: MediaHint = {},
): Promise<string | null> {
  if (path.startsWith("content://")) return contentMediaUrl(path, hint);
  // Formats the backend cannot decode (AVIF, APNG) are shown as they are.
  if (!canThumbnail(path)) return getMediaUrl(path, hint);
  const key = `${maxPx}|${path}`;
  const cached = thumbnailUrls.get(key);
  if (cached) return cached;
  const load = invoke<string | null>("get_thumbnail", { path, maxPx })
    .then((thumbPath) => (thumbPath ? convertFileSrc(thumbPath) : null))
    .catch(() => null);
  thumbnailUrls.set(key, load);
  load.then((url) => {
    if (!url) thumbnailUrls.delete(key);
  });
  return load;
}

/**
 * Give back a URL from getMediaUrl or getThumbnail. A content:// Blob drops one
 * cache reference and is revoked once nothing shows it and the cache is over
 * its byte budget; asset-protocol URLs need no cleanup, so this is a no-op.
 */
export function releaseMediaUrl(url: string | null | undefined): void {
  if (url) contentBlobs.release(url);
}

export async function pickFiles(): Promise<string[] | null> {
  const result = await open({ multiple: true, directory: false });
  if (!result) return null;
  if (Array.isArray(result)) return result;
  return [result];
}

export async function pickFolder(): Promise<string[] | null> {
  const result = await open({ multiple: false, directory: true });
  if (!result) return null;
  if (Array.isArray(result)) return result;
  return [result];
}

export async function pickSaveFolder(): Promise<string | null> {
  const result = await open({ multiple: false, directory: true });
  if (!result) return null;
  if (Array.isArray(result)) return result[0];
  return result;
}

export async function copyToClipboard(text: string): Promise<void> {
  await writeText(text);
}

/** Save pasted image/video bytes to a private cache file and return its path. */
export async function saveClipboardImage(data: Blob | Uint8Array, mime: string): Promise<string> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer());
  return invoke<string>("save_clipboard_image", bytes, { headers: { "x-mime": mime } });
}

/** Put an image file on the system clipboard as a bitmap. */
export async function copyImageToClipboard(path: string): Promise<void> {
  const url = await getMediaUrl(path, { kind: "image" });
  if (!url) throw new Error("Image is not available");
  try {
    // The clipboard plugin decodes PNG only; let the webview decode JPEG/WebP/GIF.
    const bitmap = await createImageBitmap(await (await fetch(url)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
    bitmap.close();
    const png = await canvas.convertToBlob({ type: "image/png" });
    await writeImage(new Uint8Array(await png.arrayBuffer()));
  } finally {
    releaseMediaUrl(url);
  }
}

export async function getClipboardFiles(): Promise<string[]> {
  return invoke<string[]>("get_clipboard_files");
}

export interface FilePreview {
  name: string;
  /** Raw byte count — format with fileSizeStr at render time. */
  size_bytes: number;
  extension: string;
  content: string | null;
  line_count: number;
  truncated: boolean;
}

export async function readFilePreview(path: string, maxLines?: number): Promise<FilePreview> {
  return invoke<FilePreview>("read_file_preview", { path, maxLines });
}

export async function getExplorerSelection(): Promise<string[]> {
  return invoke<string[]>("get_explorer_selection");
}

export async function setMica(enabled: boolean): Promise<void> {
  return invoke("set_mica", { enabled });
}

// ── Event listeners ──
export type UnlistenFn = () => void;

export async function onLanLog(cb: (level: string, text: string) => void): Promise<UnlistenFn> {
  return listen<{ level: string; text: string }>("lan_log", (e) =>
    cb(e.payload.level, e.payload.text),
  );
}

export async function onLanPeerDiscovered(cb: (peer: DiscoveredPeer) => void): Promise<UnlistenFn> {
  return listen<DiscoveredPeer>("lan_peer_discovered", (e) => cb(e.payload));
}

export async function onLanPeerLost(cb: (peerId: string) => void): Promise<UnlistenFn> {
  return listen<{ id: string }>("lan_peer_lost", (e) => cb(e.payload.id));
}

export interface TextReceivedEvent {
  peer_id: string;
  text: string;
  id?: string | null;
  reply_to?: string | null;
  reply_preview?: string | null;
  sent_at?: number | null;
}

export async function onLanTextReceived(
  cb: (event: TextReceivedEvent) => void,
): Promise<UnlistenFn> {
  return listen<TextReceivedEvent>("lan_text_received", (e) => cb(e.payload));
}

export interface FilesReceivedEvent {
  peer_id: string;
  files: string[];
  file_details: Array<{ name: string; path: string; size: number }>;
  id?: string | null;
  reply_to?: string | null;
  reply_preview?: string | null;
  /** True when the batch failed after these files were already saved. */
  partial?: boolean;
  expected_files?: number;
}

export async function onLanFilesReceived(
  cb: (event: FilesReceivedEvent) => void,
): Promise<UnlistenFn> {
  return listen<FilesReceivedEvent>("lan_files_received", (e) => cb(e.payload));
}

export type ChatEventReceived = ChatEventPayload & { peer_id: string };

export async function onLanChatEvent(cb: (event: ChatEventReceived) => void): Promise<UnlistenFn> {
  return listen<{
    peer_id: string;
    kind: ChatEventPayload["kind"];
    id: string;
    text?: string | null;
    emoji?: string | null;
  }>("lan_chat_event", (e) => {
    const { peer_id, kind, id } = e.payload;
    if (kind === "edit") cb({ peer_id, kind, id, text: e.payload.text ?? "" });
    else if (kind === "delete") cb({ peer_id, kind, id });
    else if (kind === "react") cb({ peer_id, kind, id, emoji: e.payload.emoji ?? null });
  });
}

export interface TransferProgress {
  direction: "send" | "receive";
  phase: "start" | "transferring" | "done" | "error";
  total_bytes?: number;
  total_files?: number;
  sent_bytes?: number;
  sent_files?: number;
  received_bytes?: number;
  received_files?: number;
  current_file?: string;
  /** Message this transfer belongs to (LanDrop 2 peers and all local sends). */
  message_id?: string | null;
  peer_id?: string | null;
}

export async function onTransferProgress(
  cb: (progress: TransferProgress) => void,
): Promise<UnlistenFn> {
  return listen<TransferProgress>("lan_transfer_progress", (e) => cb(e.payload));
}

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

// Window controls
export async function windowMinimize() {
  await getCurrentWindow().minimize();
}
export async function windowToggleMaximize() {
  await getCurrentWindow().toggleMaximize();
}
export async function windowClose() {
  await getCurrentWindow().hide();
}
export async function windowStartDrag() {
  await getCurrentWindow().startDragging();
}
export async function windowShow() {
  const win = getCurrentWindow();
  await win.show();
  await win.unminimize();
  await win.setFocus();
}

// ── Android content URI resolution ──
// On Android, file picker returns content:// URIs that Rust can't read directly.
// We use the file-helper plugin to get real filenames, FS plugin to read data,
// and a Rust command to save to a temp file.
async function prepareSendPaths(paths: string[]): Promise<PreparedSendPath[]> {
  const resolved: PreparedSendPath[] = [];
  for (const p of paths) {
    if (p.startsWith("content://")) {
      try {
        const { readFile } = await import("@tauri-apps/plugin-fs");
        // Get real filename via Android ContentResolver (Kotlin plugin)
        let name = `file_${Date.now()}`;
        try {
          const info = await invoke<{ name: string; mimeType: string }>(
            "plugin:file-helper|getFileName",
            { uri: p },
          );
          if (info.name) name = info.name;
        } catch {
          // Fallback: extract type hint from URI
          const decoded = decodeURIComponent(p);
          if (decoded.includes("image")) name = `IMG_${Date.now()}.jpg`;
          else if (decoded.includes("video")) name = `VID_${Date.now()}.mp4`;
        }
        // Read file data via FS plugin (handles content:// on Android)
        const data = await readFile(p);
        // Save one copy for transfer and one durable copy for chat history.
        // Raw request bodies: no JSON number arrays for large media.
        const headers = { "x-file-name": encodeURIComponent(name) };
        const realPath = await invoke<string>("save_temp_for_send", data, { headers });
        const historyPath = await invoke<string>("save_history_file", data, { headers });
        resolved.push({ originalPath: p, sendPath: realPath, historyPath });
      } catch (e) {
        console.error("Failed to resolve content URI:", p, e);
        resolved.push({ originalPath: p, sendPath: p, historyPath: p });
      }
    } else {
      resolved.push({ originalPath: p, sendPath: p, historyPath: p });
    }
  }
  return resolved;
}

// Global shortcut (desktop only — the plugin is imported lazily so mobile never loads it)
async function registerShortcut(shortcut: string, cb: () => void): Promise<void> {
  const { register, unregister, isRegistered } = await import("@tauri-apps/plugin-global-shortcut");
  // A reloaded page finds its old registration still held by the backend.
  const already = await isRegistered(shortcut);
  if (already) await unregister(shortcut);
  await register(shortcut, (event) => {
    if (event.state === "Pressed") cb();
  });
}

async function unregisterShortcut(shortcut: string): Promise<void> {
  const { unregister, isRegistered } = await import("@tauri-apps/plugin-global-shortcut");
  const already = await isRegistered(shortcut);
  if (already) await unregister(shortcut);
}

let activeShortcut: string | null = null;
let shortcutChanges: Promise<void> = Promise.resolve();

/**
 * Make `shortcut` the app's one global shortcut, or release it with null.
 * Changes apply strictly in the order they were asked for, and the previous
 * shortcut is released before the next one is taken. Rejects when the system
 * refuses the new shortcut (unparseable, or taken by another app); nothing is
 * registered then. `cb` is bound when the shortcut is registered.
 */
export function setGlobalShortcut(shortcut: string | null, cb: () => void): Promise<void> {
  const change = shortcutChanges.then(async () => {
    if (isMobile() || shortcut === activeShortcut) return;
    if (activeShortcut) {
      const previous = activeShortcut;
      activeShortcut = null;
      // Best effort: a registration that survives this is replaced the next
      // time the same shortcut is set (registerShortcut releases it first).
      await unregisterShortcut(previous).catch(() => {});
    }
    if (!shortcut) return;
    await registerShortcut(shortcut, cb);
    activeShortcut = shortcut;
  });
  // A refused shortcut must not block the changes queued after it.
  shortcutChanges = change.catch(() => {});
  return change;
}
