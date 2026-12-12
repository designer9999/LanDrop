/**
 * The one object components and the app shell talk to about a conversation.
 * It only wires the parts together: the outbox sends, the inbox receives, the
 * progress tracker follows transfers, the notifier decides what the user
 * hears about, and voice notes are recorded and handed to the outbox.
 */
import type {
  ChatEventReceived,
  FilesReceivedEvent,
  TextReceivedEvent,
  TransferProgress,
} from "$lib/platform/types";
import type { AppState } from "$lib/state/app-state.svelte";
import { getVoiceRecorder, type VoiceRecorder } from "$lib/audio/recorder.svelte";
import type { PlatformName } from "$lib/audio/voice";
import { PLATFORM_NAME } from "$lib/platform/platform";
import { Inbox } from "./inbox";
import { Notifier } from "./notifier";
import { Outbox } from "./outbox";
import type { ChatPorts } from "./ports";
import { ProgressTracker } from "./progress-tracker.svelte";
import { VoiceNotes } from "./voice-notes";

export interface ChatControllerOptions {
  /** The app's recorder unless a test supplies one. */
  recorder?: VoiceRecorder;
  /** The platform the microphone help speaks of. */
  platform?: PlatformName;
}

export class ChatController {
  /** Live transfer progress, for bubbles, the legacy bar and the updater. */
  readonly transfers: ProgressTracker;
  /** Recording voice notes, and where they go. */
  readonly voice: VoiceNotes;
  readonly #outbox: Outbox;
  readonly #inbox: Inbox;

  constructor(app: AppState, ports: ChatPorts, options: ChatControllerOptions = {}) {
    this.transfers = new ProgressTracker({
      message: (id) => app.messages.get(id),
      now: () => ports.now(),
    });
    this.#outbox = new Outbox(app, ports, this.transfers);
    this.#inbox = new Inbox(app, ports, new Notifier(app, ports), this.transfers);
    this.voice = new VoiceNotes(
      app,
      ports,
      this.#outbox,
      options.recorder ?? getVoiceRecorder(),
      options.platform ?? PLATFORM_NAME,
    );
  }

  // ── Outgoing ──

  sendDraft(): Promise<void> {
    return this.#outbox.sendDraft();
  }

  retry(messageId: string): Promise<void> {
    return this.#outbox.retry(messageId);
  }

  cancel(messageId: string): Promise<void> {
    return this.#outbox.cancel(messageId);
  }

  forward(messageId: string, toPeerId: string): Promise<void> {
    return this.#outbox.forward(messageId, toPeerId);
  }

  deleteForEveryone(messageId: string): Promise<void> {
    return this.#outbox.deleteForEveryone(messageId);
  }

  deleteForMe(messageId: string | ReadonlySet<string>): void {
    this.#outbox.deleteForMe(messageId);
  }

  react(messageId: string, emoji: string | null): Promise<void> {
    return this.#outbox.react(messageId, emoji);
  }

  // ── Incoming (backend events) ──

  handleText(event: TextReceivedEvent): void {
    this.#inbox.handleText(event);
  }

  handleFiles(event: FilesReceivedEvent): void {
    this.#inbox.handleFiles(event);
  }

  handleChatEvent(event: ChatEventReceived): void {
    this.#inbox.handleChatEvent(event);
  }

  handleProgress(event: TransferProgress): void {
    // The inbox first: the tracker only follows a batch whose bubble exists.
    this.#inbox.handleTransfer(event);
    this.transfers.handle(event);
  }
}
