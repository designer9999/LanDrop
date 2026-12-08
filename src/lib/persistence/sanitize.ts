/**
 * Pure sanitizers/normalizers for persisted state — no runes, unit-testable.
 * Everything here validates untrusted JSON (Tauri Store snapshots, legacy
 * localStorage, attachments named by a peer) into the typed model.
 */
import { sanitizeVoiceMeta } from "$lib/audio/voice";
import { fileNameFromPath, isAudio, isImage, isVideo } from "$lib/utils/file-utils";
import { clipText, wellFormed } from "$lib/utils/text";
import { PEER_COLORS, placeholderDevice } from "$lib/state/model";
import type {
  DiscoveredDevice,
  MessageAttachment,
  MessageEntry,
  MessageStatus,
} from "$lib/state/model";

const MAX_FOLDER_CHILDREN_IN_HISTORY = 100;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isMessageDirection(value: unknown): value is MessageEntry["direction"] {
  return value === "sent" || value === "received";
}

function isAttachmentType(value: unknown): value is MessageAttachment["type"] {
  return (
    value === "image" ||
    value === "video" ||
    value === "audio" ||
    value === "file" ||
    value === "folder"
  );
}

/**
 * A string field, holding whole characters only: half of one would make the
 * history database refuse every write it is part of (utils/text.ts).
 */
function stringValue(value: unknown, fallback = ""): string {
  return typeof value === "string" ? wellFormed(value) : fallback;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function sanitizeAttachment(raw: unknown, depth = 0): MessageAttachment | null {
  if (!isRecord(raw)) return null;

  const path = stringValue(raw.path);
  const name = stringValue(raw.name, fileNameFromPath(path, "item"));
  let type: MessageAttachment["type"] = isAttachmentType(raw.type) ? raw.type : "file";
  const rawChildren = Array.isArray(raw.children)
    ? raw.children
    : isRecord(raw.children)
      ? [raw.children]
      : [];

  if (rawChildren.length > 0) type = "folder";
  if (!name && !path) return null;
  // Media kinds follow the current extension lists: LanDrop 2.0 also typed .svg
  // and .avi as media, which the backend never serves (they showed a broken tile).
  if (type === "image" && !isImage(name) && !isImage(path)) type = "file";
  if (type === "video" && !isVideo(name) && !isVideo(path)) type = "file";
  if (type === "audio" && !isAudio(name) && !isAudio(path)) type = "file";

  const attachment: MessageAttachment = {
    name,
    path,
    type,
  };

  const size = stringValue(raw.size);
  if (size) attachment.size = size;

  const fileCount = numberValue(raw.fileCount);
  if (fileCount !== undefined) attachment.fileCount = fileCount;

  if (type === "audio") {
    const voice = sanitizeVoiceMeta(raw.voice);
    if (voice) attachment.voice = voice;
  }

  if (type === "folder" && depth < 1) {
    const children = rawChildren
      .slice(0, MAX_FOLDER_CHILDREN_IN_HISTORY)
      .map((child) => sanitizeAttachment(child, depth + 1))
      .filter((child): child is MessageAttachment => child !== null);

    if (children.length > 0) attachment.children = children;
    attachment.fileCount = Math.max(fileCount ?? 0, rawChildren.length, children.length);
  }

  return attachment;
}

export function sanitizeAttachments(raw: unknown): MessageAttachment[] | undefined {
  const values = Array.isArray(raw) ? raw : isRecord(raw) ? [raw] : [];
  const attachments = values
    .map((attachment) => sanitizeAttachment(attachment))
    .filter((attachment): attachment is MessageAttachment => attachment !== null);
  return attachments.length > 0 ? attachments : undefined;
}

export function sanitizeMessage(raw: unknown): MessageEntry | null {
  if (!isRecord(raw)) return null;

  const peerId = stringValue(raw.peerId);
  const direction = isMessageDirection(raw.direction) ? raw.direction : null;
  if (!peerId || !direction) return null;

  // The history database needs both, so an empty one is replaced like a missing one.
  const id = stringValue(raw.id) || crypto.randomUUID();
  const timestamp = stringValue(raw.timestamp) || new Date().toISOString();
  const text = stringValue(raw.text);
  const attachments = sanitizeAttachments(raw.attachments);

  const message: MessageEntry = {
    id,
    peerId,
    direction,
    text,
    timestamp,
  };
  if (raw.starred === true) message.starred = true;
  if (raw.deleted === true) {
    // Tombstones keep no content, whatever an older or edited snapshot says.
    message.deleted = true;
    message.text = "";
    return message;
  }
  if (attachments) message.attachments = attachments;

  const status = sanitizeStatus(raw.status);
  if (status) message.status = status;
  const error = stringValue(raw.error);
  if (error && status === "failed") message.error = clipText(error, 300);
  if (status === "failed" && raw.status !== "failed") {
    message.error = "Interrupted when LanDrop closed";
  }

  const replyTo = stringValue(raw.replyTo);
  if (replyTo) {
    message.replyTo = replyTo;
    const replyPreview = clipText(stringValue(raw.replyPreview), 200);
    if (replyPreview) message.replyPreview = replyPreview;
  }
  const editedAt = stringValue(raw.editedAt);
  if (editedAt) message.editedAt = editedAt;

  if (isRecord(raw.reactions)) {
    const mine = clipText(stringValue(raw.reactions.mine), 16);
    const theirs = clipText(stringValue(raw.reactions.theirs), 16);
    if (mine || theirs) {
      message.reactions = {};
      if (mine) message.reactions.mine = mine;
      if (theirs) message.reactions.theirs = theirs;
    }
  }

  if (Array.isArray(raw.sendPaths)) {
    const sendPaths = raw.sendPaths
      .filter((path): path is string => typeof path === "string" && path.length > 0)
      .map(wellFormed);
    if (sendPaths.length > 0) message.sendPaths = sendPaths.slice(0, 1000);
  }
  return message;
}

/**
 * In-flight states cannot survive a restart: a send or receive that was still
 * running when the app closed is shown as failed so it can be retried.
 */
function sanitizeStatus(raw: unknown): MessageStatus | undefined {
  switch (raw) {
    case "sent":
    case "delivered":
    case "failed":
      return raw;
    case "sending":
    case "receiving":
      return "failed";
    default:
      return undefined;
  }
}

export function sanitizeMessages(raw: unknown): MessageEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((message) => sanitizeMessage(message))
    .filter((message): message is MessageEntry => message !== null);
}

/**
 * A message as the history database keeps it: sanitized like any saved
 * message, so a send or receive still in flight is stored as failed and a
 * restart shows Retry. Null for something that is not a message.
 */
export function storedMessage(message: MessageEntry): MessageEntry | null {
  return sanitizeMessage(message);
}

// The bounds the history database checks before it stores a message
// (src-tauri/src/store/history.rs, `validate`). It refuses a whole write for
// one message outside them, so nothing outside them is sent.
const MAX_STORED_ID_BYTES = 256;
const MAX_STORED_TIMESTAMP_BYTES = 64;
const MAX_STORED_BODY_BYTES = 8 * 1024 * 1024;

const encoder = new TextEncoder();

/** UTF-8 length, counted only when the string could be longer than `max` bytes. */
function fitsBytes(text: string, max: number): boolean {
  if (text.length * 3 <= max) return true;
  if (text.length > max) return false;
  return encoder.encode(text).length <= max;
}

/** Whether the history database accepts this message. */
export function isStorable(message: MessageEntry): boolean {
  const { id, peerId, timestamp } = message;
  return (
    id.length > 0 &&
    peerId.length > 0 &&
    timestamp.length > 0 &&
    fitsBytes(id, MAX_STORED_ID_BYTES) &&
    fitsBytes(peerId, MAX_STORED_ID_BYTES) &&
    fitsBytes(timestamp, MAX_STORED_TIMESTAMP_BYTES) &&
    fitsBytes(JSON.stringify(message), MAX_STORED_BODY_BYTES)
  );
}

export function normalizeHydratedDevices(
  rawDevices: unknown,
  messages: readonly MessageEntry[],
): DiscoveredDevice[] {
  const devices: DiscoveredDevice[] = Array.isArray(rawDevices)
    ? rawDevices
        .filter(isRecord)
        .map((device, index) => ({
          id: stringValue(device.id),
          alias: stringValue(device.alias, stringValue(device.id).slice(0, 8) || "Device"),
          deviceType: stringValue(device.deviceType, stringValue(device.device_type, "desktop")),
          ip: "",
          online: false,
          color: numberValue(device.color) ?? index % PEER_COLORS.length,
          avatarIcon: stringValue(device.avatarIcon) || undefined,
          // outFolder deliberately not restored — Rust owns receive folders
        }))
        .filter((device) => device.id)
    : [];

  const seen = new Set(devices.map((device) => device.id));
  for (const message of messages) {
    if (seen.has(message.peerId)) continue;
    seen.add(message.peerId);
    devices.push(placeholderDevice(message.peerId, devices.length % PEER_COLORS.length));
  }

  return devices;
}

export function devicesForPersistence(devices: readonly DiscoveredDevice[]): DiscoveredDevice[] {
  return devices.map((device) => ({
    ...device,
    online: false,
    ip: "",
    network: undefined,
    lanIp: undefined,
    tailscaleIp: undefined,
    // Receive folders are owned by the Rust backend (receive_folders.json)
    // and hydrated from get_receive_folder_settings at startup.
    outFolder: undefined,
  }));
}

export function sanitizeLastRead(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {};
  const result: Record<string, string> = {};
  for (const [peerId, at] of Object.entries(raw)) {
    if (peerId && typeof at === "string" && at) result[peerId] = at;
  }
  return result;
}
