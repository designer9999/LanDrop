/**
 * Payload and result types of the Rust backend's commands and events. The
 * shapes are the contract with `src-tauri`; nothing here runs.
 */
import type { VoiceMeta } from "$lib/state/model";

export interface StatusResponse {
  ok: boolean;
  app_version: string;
  local_ip: string;
}

/**
 * What `get_file_info` reports about a path. A directory has type "folder"
 * and the number of files inside it; a file has its lower-case extension with
 * the dot ("." when the name has none).
 */
export type FileInfo =
  | {
      name: string;
      /** Raw byte count — format with fileSizeStr at render time. */
      size_bytes: number;
      type: "folder";
      /** Files inside the folder, at any depth. */
      count: number;
    }
  | {
      name: string;
      /** Raw byte count — format with fileSizeStr at render time. */
      size_bytes: number;
      type: `.${string}`;
      count?: null;
    };

export interface FilePreview {
  name: string;
  /** Raw byte count — format with fileSizeStr at render time. */
  size_bytes: number;
  extension: string;
  content: string | null;
  line_count: number;
  truncated: boolean;
}

/** One file of an outgoing batch: where it was picked, sent from and kept. */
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

export interface ReceiveFolderSettings {
  default_out_folder: string;
  peer_folders: Record<string, string>;
  sort_by_date: boolean;
}

export interface FirewallStatus {
  supported: boolean;
  configured: boolean;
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

export interface TailscaleStatus {
  state: "available" | "unavailable" | "stopped";
  message: string;
}

export interface SendOptions {
  peerIp?: string;
  messageId?: string;
  replyTo?: string;
  replyPreview?: string;
  /** Files only: the one audio file is a voice note. */
  voice?: VoiceMeta;
}

/** delivered: the peer confirmed it; sent: written, but the peer cannot confirm (1.8 peers). */
export interface SendOutcome {
  status: "delivered" | "sent" | "unsupported";
}

export type ChatEventPayload =
  | { kind: "edit"; id: string; text: string }
  | { kind: "delete"; id: string }
  | { kind: "react"; id: string; emoji: string | null };

export type ChatEventReceived = ChatEventPayload & { peer_id: string };

export interface TextReceivedEvent {
  peer_id: string;
  text: string;
  id?: string | null;
  reply_to?: string | null;
  reply_preview?: string | null;
  sent_at?: number | null;
}

export interface FilesReceivedEvent {
  peer_id: string;
  /** At most 200 entries, as `file_details`; `file_count` is how many files were written. */
  files: string[];
  file_details: Array<{ name: string; path: string; size: number }>;
  /** Files written by this receive, listed or not. Absent from backends before 2.1. */
  file_count?: number;
  id?: string | null;
  reply_to?: string | null;
  reply_preview?: string | null;
  /** True when the batch failed after these files were already saved. */
  partial?: boolean;
  expected_files?: number;
  /** Present when the one file was stored as a voice note (2.1 and later). */
  voice?: { duration_ms: number; waveform: string } | null;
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

/** What a caller knows about a media file, for typing a content:// copy. */
export interface MediaHint {
  /** Display name; content:// URIs rarely carry an extension themselves. */
  name?: string;
  kind?: "image" | "video" | "audio";
}

/** Where a click on a native notification leads. */
export type NotificationTarget = { kind: "peer"; peerId: string } | { kind: "updates" };

export type UnlistenFn = () => void;
