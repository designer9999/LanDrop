/**
 * The message history of every conversation, and the one path by which it
 * changes. The list is replaced, never mutated: reducers return a new array
 * when something changed and the same array otherwise.
 */
import {
  applyChatEvent,
  applyIncomingFiles,
  applyIncomingText,
  beginIncomingTransfer,
  deleteOwnMessageForEveryone,
  editOwnMessage,
  failIncomingTransfer,
  indexById,
  removeMessage,
  replaceAttachmentPath,
  setMessageStatus,
  setMyReaction,
  toggleStarred,
} from "$lib/chat/message-reducers";
import type { ChatEvent, IncomingFiles, IncomingText } from "$lib/chat/message-reducers";
import { sanitizeAttachments } from "$lib/persistence/sanitize";
import { pathsNotShown, unreferencedAttachmentPaths } from "$lib/chat/attachment-paths";
import { textMatches } from "$lib/chat/rich-text";
import { isoNow } from "./clock";
import type { MessageEntry, MessageStatus } from "./model";

export class MessagesState {
  /** Every message of every conversation, oldest first. */
  all = $state.raw<readonly MessageEntry[]>([]);
  readonly #byId = $derived(indexById(this.all));

  constructor(private readonly reconcileDrafts?: () => void) {}

  /**
   * Called with attachment paths that no message shows any more, so app-owned
   * history copies can be deleted. The backend only ever deletes files inside
   * its own media-history folder.
   */
  onFilesUnreferenced: ((paths: string[]) => void) | null = null;

  /**
   * Called after every change with the list before and after it, so the
   * change can be written to the history database. Not called by restore().
   */
  onChanged: ((previous: readonly MessageEntry[], next: readonly MessageEntry[]) => void) | null =
    null;

  // ── Reading ──

  get(id: string | null | undefined): MessageEntry | undefined {
    return id ? this.#byId.get(id) : undefined;
  }

  forPeer(peerId: string): MessageEntry[] {
    return this.all.filter((m) => m.peerId === peerId);
  }

  /**
   * Messages whose text or attachment names contain `query`, ignoring case.
   * Text is matched as it is written and as it reads (`pnpm test` matches
   * "run pnpm"), which is what the bubbles then mark.
   */
  search(query: string, peerId?: string, starredOnly = false): MessageEntry[] {
    const q = query.toLowerCase();
    return this.all.filter((m) => {
      if ((peerId && m.peerId !== peerId) || (starredOnly && !m.starred) || m.deleted) return false;
      if (m.text.toLowerCase().includes(q) || textMatches(m.text, query)) return true;
      return m.attachments?.some(
        (a) =>
          a.name.toLowerCase().includes(q) ||
          a.children?.some((child) => child.name.toLowerCase().includes(q)),
      );
    });
  }

  starred(peerId?: string): MessageEntry[] {
    return this.all.filter((m) => m.starred && (!peerId || m.peerId === peerId));
  }

  /** Timestamp of the newest message in a conversation. */
  latestTimestamp(peerId: string): string | undefined {
    return this.all.findLast((m) => m.peerId === peerId)?.timestamp;
  }

  /** Last own message that can still be edited (for the ↑ shortcut). */
  lastEditable(peerId: string): MessageEntry | null {
    for (let index = this.all.length - 1; index >= 0; index -= 1) {
      const message = this.all[index];
      if (message.peerId !== peerId || message.direction !== "sent") continue;
      if (message.deleted || message.status === "sending" || !message.text) return null;
      return message;
    }
    return null;
  }

  // ── Changing ──

  /**
   * Replace the message list. Every change goes through here, so it is
   * reported in one place: to the history database, and as the attachment
   * files that just lost their last reference — a message deleted, turned
   * into a tombstone, cleared or forgotten. There is no cap on the history.
   */
  #commit(next: readonly MessageEntry[]) {
    const previous = this.all;
    if (next === previous) return;
    this.all = next;
    this.reconcileDrafts?.();
    this.onChanged?.(previous, next);
    if (!this.onFilesUnreferenced) return;
    const orphaned = unreferencedAttachmentPaths(previous, next);
    if (orphaned.length > 0) this.onFilesUnreferenced(orphaned);
  }

  add(entry: Omit<MessageEntry, "id" | "timestamp"> & { id?: string }): MessageEntry {
    const attachments = sanitizeAttachments(entry.attachments);
    const message: MessageEntry = {
      ...entry,
      attachments,
      id: entry.id ?? crypto.randomUUID(),
      timestamp: isoNow(),
    };
    if (!attachments) delete message.attachments;
    this.#commit([...this.all, message]);
    return message;
  }

  receiveText(incoming: IncomingText) {
    this.#commit(applyIncomingText(this.all, incoming, isoNow()));
  }

  receiveFiles(incoming: IncomingFiles) {
    this.#commit(applyIncomingFiles(this.all, incoming, isoNow()));
  }

  beginReceiving(peerId: string, id: string) {
    this.#commit(beginIncomingTransfer(this.all, peerId, id, isoNow()));
  }

  failReceiving(peerId: string, id: string) {
    this.#commit(failIncomingTransfer(this.all, peerId, id));
  }

  receiveChatEvent(peerId: string, event: ChatEvent) {
    this.#commit(applyChatEvent(this.all, peerId, event, isoNow()));
  }

  setStatus(id: string, status: MessageStatus | null, error?: string) {
    this.#commit(setMessageStatus(this.all, id, status, error));
  }

  editOwn(id: string, text: string) {
    this.#commit(editOwnMessage(this.all, id, text, isoNow()));
  }

  deleteOwnForEveryone(id: string) {
    this.#commit(deleteOwnMessageForEveryone(this.all, id));
  }

  /** Remove a message from this device only. */
  remove(id: string) {
    this.#commit(removeMessage(this.all, id));
  }

  react(id: string, emoji: string | null) {
    this.#commit(setMyReaction(this.all, id, emoji));
  }

  /** Batch actions make one history update, even for a large selection. */
  removeMany(ids: ReadonlySet<string>) {
    this.#commit(this.all.filter((message) => !ids.has(message.id)));
  }

  setStarred(ids: ReadonlySet<string>, starred: boolean) {
    this.#commit(
      this.all.map((message) =>
        ids.has(message.id) && !message.deleted && !!message.starred !== starred
          ? { ...message, starred }
          : message,
      ),
    );
  }

  toggleStar(id: string) {
    this.#commit(toggleStarred(this.all, id));
  }

  updateAttachmentPath(id: string, oldPath: string, newPath: string) {
    this.#commit(replaceAttachmentPath(this.all, id, oldPath, newPath));
  }

  /**
   * Point many attachments at new paths in one change, however many there
   * are: `moves` maps a message's ID to its old and new paths.
   */
  updateAttachmentPaths(moves: ReadonlyMap<string, ReadonlyMap<string, string>>) {
    if (moves.size === 0) return;
    this.#commit(
      this.all.map((message) => {
        let moved: readonly MessageEntry[] = [message];
        for (const [oldPath, newPath] of moves.get(message.id) ?? []) {
          moved = replaceAttachmentPath(moved, message.id, oldPath, newPath);
        }
        return moved[0];
      }),
    );
  }

  /** Remove a conversation's messages, keeping the starred ones. */
  clear(peerId: string) {
    this.#commit(this.all.filter((m) => m.peerId !== peerId || m.starred));
  }

  /** Remove every message of a conversation, starred ones included. */
  forget(peerId: string) {
    this.#commit(this.all.filter((m) => m.peerId !== peerId));
  }

  /**
   * Release app-owned copies that no message ended up showing: the send they
   * were made for failed, or its message is gone.
   */
  releaseUnshown(paths: readonly string[]) {
    if (paths.length === 0 || !this.onFilesUnreferenced) return;
    const unused = pathsNotShown(paths, this.all);
    if (unused.length > 0) this.onFilesUnreferenced(unused);
  }

  /**
   * Replace the history with the stored one. Nothing is released and nothing
   * is reported as changed: this is what is on disk.
   */
  restore(messages: readonly MessageEntry[]) {
    this.all = messages;
  }
}
