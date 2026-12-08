/**
 * Everything the chat logic reaches outside the app state for: the network,
 * this window, sound and notifications, the clock. The app shell supplies the
 * real ones (src/app/chat-ports.ts); tests supply fakes.
 */
import type {
  ChatEventPayload,
  NotificationTarget,
  PreparedSendPath,
  SendOptions,
  SendOutcome,
} from "$lib/platform/types";

export interface ChatPorts {
  // ── Network ──
  sendText(peerId: string, text: string, options: SendOptions): Promise<SendOutcome>;
  /**
   * Send files or folders. `onPrepared` hears, before the send starts, where
   * each file is sent from and which copy history should keep.
   */
  sendFiles(
    peerId: string,
    paths: string[],
    options: SendOptions,
    onPrepared: (files: PreparedSendPath[]) => void,
  ): Promise<SendOutcome>;
  sendChatEvent(peerId: string, event: ChatEventPayload, peerIp?: string): Promise<SendOutcome>;
  /** Cancel a file send in flight. False when it can no longer be cancelled. */
  cancelTransfer(messageId: string): Promise<boolean>;

  // ── This window ──
  /** Whether the user is looking at the app right now. */
  windowFocused(): boolean;
  /** Bring the window to the front. */
  showWindow(): Promise<void>;

  // ── Getting the user's attention ──
  /** A short message inside the app (the snackbar). */
  notice(message: string): void;
  playSound(): void;
  nativeNotification(title: string, body: string, target: NotificationTarget): Promise<void>;

  // ── Voice notes ──
  /** Keep a recording in the app's voice-note folder; resolves with its path. */
  saveVoiceNote(data: Blob, mime: string): Promise<string>;
  /** A voice note is being recorded or played: a chime now would sound over it. */
  audioBusy(): boolean;

  // ── Clock and app lifecycle ──
  /** Monotonic milliseconds, for transfer rates. */
  now(): number;
  /** True while an app update is downloading or installing; sending waits for it. */
  updateInProgress(): boolean;
}
