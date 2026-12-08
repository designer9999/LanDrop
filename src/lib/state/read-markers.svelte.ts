/** How far each conversation has been read: what unread badges and the "new messages" divider count from. */
import { untrack } from "svelte";

export class ReadMarkersState {
  /** Timestamp of the newest message seen in each conversation, by peer ID. */
  lastReadAt = $state.raw<Readonly<Record<string, string>>>({});
  /** Last-read time captured when the open conversation was entered (unread divider). */
  unreadAfter = $state<string | undefined>(undefined);

  /**
   * Move a conversation's marker forward to `latest`. Idempotent, and it does
   * not subscribe the caller to the markers, so an effect that marks a
   * conversation read settles instead of re-running on its own write.
   */
  advance(peerId: string, latest: string | undefined) {
    if (!latest) return;
    const markers = untrack(() => this.lastReadAt);
    const current = markers[peerId];
    if (current && current >= latest) return;
    this.lastReadAt = { ...markers, [peerId]: latest };
  }

  /** A conversation was opened (or closed, with null): remember where its unread part starts. */
  enter(peerId: string | null) {
    this.unreadAfter = peerId ? this.lastReadAt[peerId] : undefined;
  }

  forget(peerId: string) {
    const { [peerId]: _forgotten, ...rest } = this.lastReadAt;
    this.lastReadAt = rest;
  }

  restore(markers: Record<string, string>) {
    this.lastReadAt = markers;
    this.unreadAfter = undefined;
  }
}
