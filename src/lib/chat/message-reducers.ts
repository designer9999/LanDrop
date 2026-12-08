/**
 * Pure conversation reducers (no runes — unit-testable).
 *
 * Every function returns a new array when something changed and the same array
 * otherwise, so callers can skip reactive writes for no-op events.
 */
import type { MessageAttachment, MessageEntry, MessageStatus } from "$lib/state/model";
import { plainText } from "./rich-text";

export interface IncomingText {
  peerId: string;
  text: string;
  id?: string | null;
  replyTo?: string | null;
  replyPreview?: string | null;
}

const MAX_REPLY_PREVIEW = 200;

function withReply(
  entry: MessageEntry,
  replyTo: string | null | undefined,
  replyPreview: string | null | undefined,
) {
  if (!replyTo) return;
  entry.replyTo = replyTo;
  const preview = replyPreview?.trim();
  if (preview) entry.replyPreview = preview.slice(0, MAX_REPLY_PREVIEW);
}

export interface IncomingFiles {
  peerId: string;
  attachments: MessageAttachment[];
  id?: string | null;
  replyTo?: string | null;
  replyPreview?: string | null;
  partial?: boolean;
}

export type ChatEvent =
  | { kind: "edit"; id: string; text: string }
  | { kind: "delete"; id: string }
  | { kind: "react"; id: string; emoji: string | null };

const newId = () => crypto.randomUUID();

/**
 * A remote ID is only trusted inside its own conversation: a peer must never be
 * able to address (and so overwrite) a message that belongs to someone else.
 */
function findReceived(messages: readonly MessageEntry[], peerId: string, id: string) {
  return messages.findIndex(
    (m) => m.id === id && m.peerId === peerId && m.direction === "received",
  );
}

function idIsFree(messages: readonly MessageEntry[], id: string) {
  return !messages.some((m) => m.id === id);
}

function replaceAt(
  messages: readonly MessageEntry[],
  index: number,
  next: MessageEntry,
): MessageEntry[] {
  const copy = messages.slice();
  copy[index] = next;
  return copy;
}

/** Add or merge an incoming text. A batch with the same ID may have arrived first. */
export function applyIncomingText(
  messages: readonly MessageEntry[],
  incoming: IncomingText,
  now: string,
): readonly MessageEntry[] {
  const id = incoming.id ?? null;
  if (id) {
    const index = findReceived(messages, incoming.peerId, id);
    if (index >= 0) {
      const existing = messages[index];
      if (existing.deleted) return messages;
      return replaceAt(messages, index, { ...existing, text: incoming.text });
    }
  }
  const entry: MessageEntry = {
    id: id && idIsFree(messages, id) ? id : newId(),
    peerId: incoming.peerId,
    direction: "received",
    text: incoming.text,
    timestamp: now,
  };
  withReply(entry, incoming.replyTo, incoming.replyPreview);
  return [...messages, entry];
}

/**
 * A retried batch reuses its message ID and resends every file; an attachment
 * with the same name replaces the earlier copy instead of appearing twice.
 */
function mergeAttachments(
  existing: readonly MessageAttachment[],
  incoming: readonly MessageAttachment[],
): MessageAttachment[] {
  const names = new Set(incoming.map((attachment) => attachment.name));
  return [...existing.filter((attachment) => !names.has(attachment.name)), ...incoming];
}

/** Add or merge incoming attachments (caption text may already be present). */
export function applyIncomingFiles(
  messages: readonly MessageEntry[],
  incoming: IncomingFiles,
  now: string,
): readonly MessageEntry[] {
  const id = incoming.id ?? null;
  const status: MessageStatus | undefined = incoming.partial ? "failed" : undefined;
  const error = incoming.partial ? "Some files did not arrive" : undefined;
  if (id) {
    const index = findReceived(messages, incoming.peerId, id);
    if (index >= 0) {
      const existing = messages[index];
      // Deleted while its files were still arriving: the tombstone stays empty.
      if (existing.deleted) return messages;
      const next: MessageEntry = {
        ...existing,
        attachments: mergeAttachments(existing.attachments ?? [], incoming.attachments),
        status,
        error,
      };
      if (!status) {
        delete next.status;
        delete next.error;
      }
      return replaceAt(messages, index, next);
    }
  }
  const entry: MessageEntry = {
    id: id && idIsFree(messages, id) ? id : newId(),
    peerId: incoming.peerId,
    direction: "received",
    text: "",
    timestamp: now,
    attachments: incoming.attachments,
  };
  withReply(entry, incoming.replyTo, incoming.replyPreview);
  if (status) {
    entry.status = status;
    entry.error = error;
  }
  return [...messages, entry];
}

/** Placeholder bubble for an incoming batch whose files are still arriving. */
export function beginIncomingTransfer(
  messages: readonly MessageEntry[],
  peerId: string,
  id: string,
  now: string,
): readonly MessageEntry[] {
  const index = findReceived(messages, peerId, id);
  if (index >= 0) {
    if (messages[index].deleted) return messages;
    return replaceAt(messages, index, { ...messages[index], status: "receiving" });
  }
  if (!idIsFree(messages, id)) return messages;
  return [
    ...messages,
    { id, peerId, direction: "received", text: "", timestamp: now, status: "receiving" },
  ];
}

/** An incoming batch failed: drop an empty placeholder, otherwise flag it. */
export function failIncomingTransfer(
  messages: readonly MessageEntry[],
  peerId: string,
  id: string,
): readonly MessageEntry[] {
  const index = findReceived(messages, peerId, id);
  if (index < 0) return messages;
  const existing = messages[index];
  if (existing.status !== "receiving") return messages;
  if (!existing.text && !existing.attachments?.length) {
    return messages.filter((_, i) => i !== index);
  }
  return replaceAt(messages, index, {
    ...existing,
    status: "failed",
    error: "The transfer was interrupted",
  });
}

/**
 * Apply a peer's edit/delete/reaction. Edits and deletions only affect messages
 * that peer sent us; reactions may target any message in the conversation.
 * Nothing is ever merged onto a tombstone.
 */
export function applyChatEvent(
  messages: readonly MessageEntry[],
  peerId: string,
  event: ChatEvent,
  now: string,
): readonly MessageEntry[] {
  if (event.kind === "react") {
    const index = messages.findIndex((m) => m.id === event.id && m.peerId === peerId);
    if (index < 0) return messages;
    const existing = messages[index];
    if (existing.deleted) return messages;
    const reactions = { ...existing.reactions };
    if (event.emoji) reactions.theirs = event.emoji.slice(0, 16);
    else delete reactions.theirs;
    const next: MessageEntry = { ...existing, reactions };
    if (!reactions.mine && !reactions.theirs) delete next.reactions;
    return replaceAt(messages, index, next);
  }

  const index = findReceived(messages, peerId, event.id);
  if (index < 0) return messages;
  const existing = messages[index];
  if (existing.deleted) return messages;
  if (event.kind === "edit") {
    if (existing.text === event.text) return messages;
    return replaceAt(messages, index, { ...existing, text: event.text, editedAt: now });
  }
  return replaceAt(messages, index, tombstone(existing));
}

function tombstone(message: MessageEntry): MessageEntry {
  return {
    id: message.id,
    peerId: message.peerId,
    direction: message.direction,
    timestamp: message.timestamp,
    text: "",
    deleted: true,
  };
}

/** Local edit of one of our own sent messages. */
export function editOwnMessage(
  messages: readonly MessageEntry[],
  id: string,
  text: string,
  now: string,
): readonly MessageEntry[] {
  const index = messages.findIndex((m) => m.id === id && m.direction === "sent" && !m.deleted);
  if (index < 0 || messages[index].text === text) return messages;
  return replaceAt(messages, index, { ...messages[index], text, editedAt: now });
}

/** "Delete for everyone" on our side: our own message becomes a tombstone. */
export function deleteOwnMessageForEveryone(
  messages: readonly MessageEntry[],
  id: string,
): readonly MessageEntry[] {
  const index = messages.findIndex((m) => m.id === id && m.direction === "sent");
  if (index < 0) return messages;
  return replaceAt(messages, index, tombstone(messages[index]));
}

export function removeMessage(
  messages: readonly MessageEntry[],
  id: string,
): readonly MessageEntry[] {
  const next = messages.filter((m) => m.id !== id);
  return next.length === messages.length ? messages : next;
}

export function setMyReaction(
  messages: readonly MessageEntry[],
  id: string,
  emoji: string | null,
): readonly MessageEntry[] {
  const index = messages.findIndex((m) => m.id === id);
  if (index < 0) return messages;
  const existing = messages[index];
  const reactions = { ...existing.reactions };
  if (emoji) reactions.mine = emoji;
  else delete reactions.mine;
  const next: MessageEntry = { ...existing, reactions };
  if (!reactions.mine && !reactions.theirs) delete next.reactions;
  return replaceAt(messages, index, next);
}

export function setMessageStatus(
  messages: readonly MessageEntry[],
  id: string,
  status: MessageStatus | null,
  error?: string,
): readonly MessageEntry[] {
  const index = messages.findIndex((m) => m.id === id);
  if (index < 0) return messages;
  const next: MessageEntry = { ...messages[index] };
  if (status) next.status = status;
  else delete next.status;
  if (error) next.error = error;
  else delete next.error;
  return replaceAt(messages, index, next);
}

export function toggleStarred(
  messages: readonly MessageEntry[],
  id: string,
): readonly MessageEntry[] {
  const index = messages.findIndex((m) => m.id === id);
  if (index < 0) return messages;
  return replaceAt(messages, index, { ...messages[index], starred: !messages[index].starred });
}

/** Point one attachment of a message (or one file inside a folder attachment) at a new path. */
export function replaceAttachmentPath(
  messages: readonly MessageEntry[],
  id: string,
  oldPath: string,
  newPath: string,
): readonly MessageEntry[] {
  const index = messages.findIndex((m) => m.id === id);
  const message = messages[index];
  if (!message?.attachments?.length) return messages;
  let changed = false;
  const attachments = message.attachments.map((attachment) => {
    const children = attachment.children?.map((child) => {
      if (child.path !== oldPath) return child;
      changed = true;
      return { ...child, path: newPath };
    });
    if (attachment.path === oldPath) {
      changed = true;
      return { ...attachment, path: newPath, children };
    }
    return children ? { ...attachment, children } : attachment;
  });
  return changed ? replaceAt(messages, index, { ...message, attachments }) : messages;
}

/** Keep at most `max` messages: every starred one, then the newest of the rest. */
export function pruneHistory(
  messages: readonly MessageEntry[],
  max: number,
): readonly MessageEntry[] {
  if (messages.length <= max) return messages;
  const starred = messages.filter((m) => m.starred);
  const unstarred = messages.filter((m) => !m.starred);
  const keep = Math.max(0, max - starred.length);
  const recentUnstarred = keep > 0 ? unstarred.slice(-keep) : [];
  return [...recentUnstarred, ...starred].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

/** The messages by ID, for lookups that would otherwise scan the history. */
export function indexById(messages: readonly MessageEntry[]): ReadonlyMap<string, MessageEntry> {
  return new Map(messages.map((message) => [message.id, message]));
}

/**
 * One-line preview of a message for conversation lists, reply quotes and
 * notifications: plain text, without code fences or backticks.
 */
export function messagePreview(message: MessageEntry | undefined): string {
  if (!message) return "";
  if (message.deleted) return "Message deleted";
  const text = plainText(message.text);
  if (text) return text;
  const attachments = message.attachments ?? [];
  if (attachments.length === 0) {
    return message.status === "receiving" ? "Receiving files…" : "";
  }
  if (attachments.length === 1) {
    const [only] = attachments;
    if (only.type === "image") return "Photo";
    if (only.type === "video") return "Video";
    return only.name;
  }
  const images = attachments.filter((a) => a.type === "image").length;
  const videos = attachments.filter((a) => a.type === "video").length;
  if (images === attachments.length) return `${images} photos`;
  if (videos === attachments.length) return `${videos} videos`;
  return `${attachments.length} items`;
}

/**
 * The text of a reply's quote: the quoted message itself while this
 * conversation still has it, else the preview saved with the reply. That one
 * was written by the peer, perhaps by a version that sent raw text.
 */
export function quotedText(target: MessageEntry | undefined, savedPreview?: string): string {
  return target ? messagePreview(target) : plainText(savedPreview ?? "");
}
