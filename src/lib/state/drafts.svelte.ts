/**
 * Composer drafts, one per conversation: text, queued attachments, and the
 * message being replied to or edited. Files queued before any conversation is
 * open (the quick-send hotkey) wait in the unassigned draft.
 */
import { SvelteSet } from "svelte/reactivity";
import type { FileInfo } from "$lib/platform/types";
import type { Draft, MessageEntry, SelectedFile, VoiceMeta } from "./model";

/** Draft key for attachments queued before any conversation is open. */
const UNASSIGNED = "";

/** What a conversation without a stored draft reads as. Shared, so never written to. */
const EMPTY: Draft = { text: "", files: [] };

function isEmpty(draft: Draft | undefined): boolean {
  return (
    !draft || (!draft.text.trim() && draft.files.length === 0 && !draft.replyTo && !draft.editingId)
  );
}

export class DraftsState {
  /** Drafts by peer ID; the unassigned draft is under "". */
  byPeer = $state.raw<Readonly<Record<string, Draft>>>({});

  /** Keep the app open while an OS picker, camera or clipboard operation owns the next draft. */
  #preparing = $state(0);

  get preparingAttachments(): boolean {
    return this.#preparing > 0;
  }

  async prepareAttachments(action: () => Promise<void>) {
    this.#preparing++;
    try {
      await action();
    } finally {
      this.#preparing--;
    }
  }

  /** Unsent text or attachments in any conversation (blocks app updates). */
  readonly hasAny = $derived(Object.values(this.byPeer).some((draft) => !isEmpty(draft)));
  /** Preserve the user's own draft if its quoted or edited message disappears. */
  reconcile(find: (id: string) => MessageEntry | undefined) {
    for (const [key, draft] of Object.entries(this.byPeer)) {
      const id = draft.editingId ?? draft.replyTo;
      if (!id) continue;
      const target = find(id);
      if (target && !target.deleted && target.peerId === key) continue;
      this.update(key, () => ({
        text: draft.editingId ? (draft.stash ?? "") : draft.text,
        files: draft.files,
      }));
    }
  }

  /** Attachments queued before any conversation was opened. */
  readonly unassignedFileCount = $derived(this.byPeer[UNASSIGNED]?.files.length ?? 0);

  /**
   * Release only app-owned recordings and private media copies removed unsent.
   */
  onFilesDiscarded: ((paths: string[]) => void) | null = null;

  /** The draft of a conversation, or the unassigned one for null. */
  get(peerId: string | null): Draft {
    return this.byPeer[peerId ?? UNASSIGNED] ?? EMPTY;
  }

  isEmpty(peerId: string | null): boolean {
    return isEmpty(this.byPeer[peerId ?? UNASSIGNED]);
  }

  update(peerId: string | null, change: (draft: Draft) => Draft) {
    const key = peerId ?? UNASSIGNED;
    this.byPeer = { ...this.byPeer, [key]: change(this.byPeer[key] ?? EMPTY) };
  }

  /**
   * Queue a file in one conversation's draft. Async producers (paste, pickers,
   * drops) capture the target first so switching conversations mid-save can't
   * redirect the file to someone else.
   */
  addFile(peerId: string | null, path: string, info: FileInfo | null, voice?: VoiceMeta) {
    this.addFiles(peerId, [voice ? { path, info, voice } : { path, info }]);
  }

  addFiles(peerId: string | null, files: readonly SelectedFile[]) {
    const known = new SvelteSet(this.get(peerId).files.map((file) => file.path));
    const fresh = files.filter(({ path }) => {
      if (known.has(path)) return false;
      known.add(path);
      return true;
    });
    if (fresh.length)
      this.update(peerId, (draft) => ({ ...draft, files: [...draft.files, ...fresh] }));
  }

  /** Take a file out of a draft unsent. A voice note's recording is let go. */
  removeFile(peerId: string | null, path: string) {
    const removed = this.get(peerId).files.filter((file) => file.path === path);
    if (removed.length === 0) return;
    this.update(peerId, (draft) => ({
      ...draft,
      files: draft.files.filter((file) => file.path !== path),
    }));
    this.#discard(removed);
  }

  /** Remove exactly the queue entries that were sent; anything added meanwhile stays. */
  removeSent(peerId: string | null, sent: readonly SelectedFile[]) {
    if (!this.byPeer[peerId ?? UNASSIGNED]) return;
    this.update(peerId, (draft) => ({
      ...draft,
      files: draft.files.filter((file) => !sent.includes(file)),
    }));
  }

  /** Attachments queued before any conversation was open follow the first one opened. */
  adoptUnassigned(peerId: string) {
    const { [UNASSIGNED]: pending, ...rest } = this.byPeer;
    if (isEmpty(pending)) return;
    const draft = this.get(peerId);
    const files = pending.files.filter((file) => !draft.files.some((f) => f.path === file.path));
    this.byPeer = { ...rest, [peerId]: { ...draft, files: [...draft.files, ...files] } };
  }

  clearUnassigned() {
    this.forget(UNASSIGNED);
  }

  forget(peerId: string) {
    const { [peerId]: forgotten, ...rest } = this.byPeer;
    this.byPeer = rest;
    if (forgotten) this.#discard(forgotten.files);
  }

  #discard(files: readonly SelectedFile[]) {
    const owned = files.filter((file) => file.voice || file.mediaSource).map((file) => file.path);
    if (owned.length > 0) this.onFilesDiscarded?.(owned);
  }
}

/**
 * The draft the composer is editing: the open conversation's, or the
 * unassigned one while none is open. Reply and edit targets are resolved to
 * their messages here.
 */
export class ActiveDraft {
  readonly #drafts: DraftsState;
  readonly #peerId: () => string | null;
  readonly #message: (id: string) => MessageEntry | undefined;

  /** The draft as stored. */
  readonly value: Draft;
  readonly hasFiles: boolean;
  readonly replyingTo: MessageEntry | null;
  readonly editing: MessageEntry | null;

  constructor(
    drafts: DraftsState,
    peerId: () => string | null,
    message: (id: string) => MessageEntry | undefined,
  ) {
    this.#drafts = drafts;
    this.#peerId = peerId;
    this.#message = message;
    this.value = $derived(drafts.get(peerId()));
    this.hasFiles = $derived(this.value.files.length > 0);
    this.replyingTo = $derived(this.#resolve(this.value.replyTo));
    this.editing = $derived(this.#resolve(this.value.editingId));
  }

  #resolve(id: string | undefined): MessageEntry | null {
    return id ? (this.#message(id) ?? null) : null;
  }

  #update(change: (draft: Draft) => Draft) {
    this.#drafts.update(this.#peerId(), change);
  }

  get text(): string {
    return this.value.text;
  }

  set text(text: string) {
    this.#update((draft) => ({ ...draft, text }));
  }

  get files(): readonly SelectedFile[] {
    return this.value.files;
  }

  removeFile(path: string) {
    this.#drafts.removeFile(this.#peerId(), path);
  }

  setReplyTo(messageId: string | null) {
    this.#update((draft) => {
      // Leaving edit mode for a reply restores the text typed before editing.
      const { editingId, stash, ...rest } = draft;
      const text = editingId ? (stash ?? "") : draft.text;
      return { ...rest, text, replyTo: messageId ?? undefined };
    });
  }

  /** Enter edit mode: the composer temporarily holds the message's text. */
  startEditing(messageId: string) {
    const message = this.#message(messageId);
    if (!message || message.direction !== "sent" || message.deleted) return;
    this.#update((draft) => ({
      ...draft,
      editingId: messageId,
      replyTo: undefined,
      // Remember the unsent draft so cancelling an edit restores it.
      stash: draft.editingId ? draft.stash : draft.text,
      text: message.text,
    }));
  }

  stopEditing() {
    this.#update((draft) => {
      if (!draft.editingId) return draft;
      const { editingId: _editingId, stash, ...rest } = draft;
      return { ...rest, text: stash ?? "" };
    });
  }
}
