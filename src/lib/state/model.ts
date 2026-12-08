/**
 * Shared application model: types, constants and the smallest constructors.
 * No runes, so persistence code and tests can import it without compiling
 * Svelte state modules.
 */
import type { FileInfo } from "$lib/platform/types";

// ── Device (discovered over LAN or Tailscale) ──

export interface DiscoveredDevice {
  id: string; // UUID from remote device (persistent)
  alias: string; // display name from mDNS
  deviceType: string; // "desktop" or "mobile"
  ip: string; // current IP address
  online: boolean; // currently discovered in this session
  network?: "lan" | "tailscale"; // preferred/last successful route
  caps?: string[]; // protocol capabilities advertised this session ("ack", "chat2")
  lanIp?: string;
  tailscaleIp?: string;
  color: number; // auto-assigned avatar color
  avatarIcon?: string; // optional user-selected avatar icon
  outFolder?: string; // per-device output folder (display copy; Rust owns it)
}

/** Stand-in for a peer known only by its ID: history without a saved device, or traffic before discovery. */
export function placeholderDevice(peerId: string, color: number): DiscoveredDevice {
  return {
    id: peerId,
    alias: `Device-${peerId.slice(0, 8)}`,
    deviceType: "desktop",
    ip: "",
    online: false,
    color,
  };
}

/** One row of the conversation list. */
export interface Conversation {
  device: DiscoveredDevice;
  last?: MessageEntry;
  unread: number;
}

export interface LogEntry {
  level: "info" | "warn" | "error" | "success";
  text: string;
  time: string;
}

/** What makes an audio attachment a voice note: how long it plays, and its outline. */
export interface VoiceMeta {
  durationMs: number;
  /** One byte per bar, base64 (src/lib/audio/waveform.ts); empty when unknown. */
  waveform: string;
}

export interface MessageAttachment {
  name: string;
  path: string;
  size?: string;
  type: "image" | "video" | "audio" | "file" | "folder";
  fileCount?: number;
  children?: MessageAttachment[];
  /** An audio attachment recorded as a voice note. */
  voice?: VoiceMeta;
}

/**
 * sending → sent (peer has no receipts) | delivered (peer acknowledged) | failed.
 * "receiving" marks an incoming batch whose files are still arriving.
 */
export type MessageStatus = "sending" | "sent" | "delivered" | "failed" | "receiving";

export interface MessageReactions {
  mine?: string;
  theirs?: string;
}

export interface MessageEntry {
  /** Shared with the peer when both run LanDrop 2 (sender-generated UUID). */
  id: string;
  peerId: string;
  direction: "sent" | "received";
  text: string;
  timestamp: string;
  starred?: boolean;
  attachments?: MessageAttachment[];
  status?: MessageStatus;
  error?: string;
  replyTo?: string;
  /** Short text of the quoted message, shown when the original isn't available. */
  replyPreview?: string;
  editedAt?: string;
  /** Tombstone: the sender deleted this message for everyone. */
  deleted?: boolean;
  reactions?: MessageReactions;
  /** Original local paths of a sent attachment batch, kept so a failed send can be retried. */
  sendPaths?: string[];
}

/** Live byte progress of a message's attachments (transient, never persisted). */
export interface MessageProgress {
  bytes: number;
  total: number;
  files: number;
  totalFiles: number;
  rateBps?: number;
}

/** Composer state kept separately for every conversation. */
export interface Draft {
  text: string;
  files: readonly SelectedFile[];
  replyTo?: string;
  editingId?: string;
  /** Text typed before entering edit mode, restored when the edit is cancelled. */
  stash?: string;
}

export interface SelectedFile {
  path: string;
  info: FileInfo | null;
  /** A voice note recorded for this draft (an app-owned file). */
  voice?: VoiceMeta;
}

export interface HotkeySettings {
  quickSend: string;
  enabled: boolean;
}

export const DEFAULT_HOTKEYS: HotkeySettings = { quickSend: "F3", enabled: false };

export interface ReceiveOptions {
  outFolder?: string;
  sortByDate?: boolean;
}

/**
 * The small saved state in app-state.json. Since version 3 it holds no
 * messages: they live in the history database, one row each.
 */
export interface PersistedAppState {
  version: number;
  devices: DiscoveredDevice[];
  activeDeviceId: string | null;
  /**
   * The message history, in snapshots before version 3 only. Such a snapshot
   * is moved into the history database once (src/app/restore.ts).
   */
  messages?: MessageEntry[];
  /** ISO time each conversation was last viewed, for unread badges. */
  lastReadAt?: Record<string, string>;
  notificationsEnabled: boolean;
  popOnReceive: boolean;
  receiveOptions: ReceiveOptions;
  hotkeys: HotkeySettings;
}

export const PERSISTED_STATE_VERSION = 3;

export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "🙏", "🔥"];

export const PEER_COLORS = [
  "#6750A4",
  "#00897B",
  "#E65100",
  "#1565C0",
  "#AD1457",
  "#558B2F",
  "#6D4C41",
  "#546E7A",
];
