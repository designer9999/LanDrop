/**
 * Everything a peer sends us: texts, file batches (from the first progress
 * event to the saved files), edits, deletions and reactions. Incoming traffic
 * never retargets an open conversation or a draft.
 */
import type {
  ChatEventReceived,
  FilesReceivedEvent,
  TextReceivedEvent,
  TransferProgress,
} from "$lib/platform/types";
import type { AppState } from "$lib/state/app-state.svelte";
import { voiceLabel, voiceMetaFromWire } from "$lib/audio/voice";
import { attachmentsFromReceived } from "./attachments";
import { messagePreview } from "./message-reducers";
import { plainText } from "./rich-text";
import type { Notifier } from "./notifier";
import type { ChatPorts } from "./ports";
import type { ProgressTracker } from "./progress-tracker.svelte";

export class Inbox {
  readonly #app: AppState;
  readonly #ports: ChatPorts;
  readonly #notifier: Notifier;
  readonly #transfers: ProgressTracker;

  constructor(app: AppState, ports: ChatPorts, notifier: Notifier, transfers: ProgressTracker) {
    this.#app = app;
    this.#ports = ports;
    this.#notifier = notifier;
    this.#transfers = transfers;
  }

  handleText(event: TextReceivedEvent) {
    this.#revealPeer(event.peer_id);
    this.#app.messages.receiveText({
      peerId: event.peer_id,
      text: event.text,
      id: event.id,
      replyTo: event.reply_to,
      replyPreview: event.reply_preview,
    });
    this.#app.logs.add(
      "info",
      `Received text from ${event.peer_id.slice(0, 8)} (${event.text.length} chars)`,
    );
    this.#arrived(event.peer_id, plainText(event.text));
  }

  handleFiles(event: FilesReceivedEvent) {
    this.#revealPeer(event.peer_id);
    const files = event.files ?? [];
    // The event lists at most 200 files; file_count is how many were written.
    const count = Math.max(event.file_count ?? 0, files.length);
    const attachments = attachmentsFromReceived(
      event.file_details ?? [],
      count,
      voiceMetaFromWire(event.voice),
    );
    const voice = attachments.length === 1 ? attachments[0].voice : undefined;
    if (attachments.length > 0) {
      this.#app.messages.receiveFiles({
        peerId: event.peer_id,
        id: event.id,
        replyTo: event.reply_to,
        replyPreview: event.reply_preview,
        attachments,
        partial: event.partial,
      });
    }
    if (event.id) this.#transfers.forget(event.id);
    const body = event.partial
      ? `Received ${count} of ${event.expected_files ?? count} items (interrupted)`
      : voice
        ? voiceLabel(voice.durationMs)
        : count === 1 && files.length === 1
          ? `Received ${files[0]}`
          : `Received ${count} items`;
    this.#arrived(event.peer_id, body);
  }

  handleChatEvent(event: ChatEventReceived) {
    const { peer_id: peerId, ...payload } = event;
    const { messages } = this.#app;
    const before = messages.get(payload.id);
    messages.receiveChatEvent(peerId, payload);
    // The reducer only accepts a reaction inside that peer's own conversation
    // and never on a tombstone; announce nothing it turned down.
    const accepted = messages.get(payload.id) !== before;
    if (accepted && payload.kind === "react" && payload.emoji && before?.direction === "sent") {
      this.#notifier.reactionArrived(peerId, payload.emoji, messagePreview(before));
    }
  }

  /**
   * The start and the failure of an incoming batch, as told by its progress
   * events: a placeholder bubble appears with the first one and is dropped, or
   * flagged, when the transfer fails. Batches without a message ID (1.8 peers)
   * have no bubble until their files arrive.
   */
  handleTransfer(event: TransferProgress) {
    const id = event.message_id;
    if (event.direction !== "receive" || !id || !event.peer_id) return;
    if (event.phase === "start") {
      this.#ensurePeer(event.peer_id);
      this.#app.messages.beginReceiving(event.peer_id, id);
    } else if (event.phase === "error") {
      this.#app.messages.failReceiving(event.peer_id, id);
    }
  }

  /** A peer that sends to us is listed even when discovery has not announced it. */
  #ensurePeer(peerId: string) {
    if (this.#app.devices.ensure(peerId)) {
      this.#app.logs.add(
        "warn",
        `Recovered hidden peer ${peerId.slice(0, 8)} from inbound traffic`,
      );
    }
  }

  /** Open the sender's conversation only when nothing else is open or waiting. */
  #revealPeer(peerId: string) {
    this.#ensurePeer(peerId);
    const app = this.#app;
    if (
      !app.activeDeviceId &&
      app.activeView === "transfer" &&
      app.drafts.unassignedFileCount === 0
    ) {
      app.setActiveDevice(peerId, { adoptUnassigned: false });
    }
  }

  #arrived(peerId: string, body: string) {
    const app = this.#app;
    const viewing =
      app.activeView === "transfer" && app.activeDeviceId === peerId && this.#ports.windowFocused();
    if (viewing) app.markRead(peerId);
    this.#notifier.messageArrived(peerId, body);
  }
}
