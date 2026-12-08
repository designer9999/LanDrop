/**
 * Decides how the user hears about incoming traffic: the chime, a native
 * notification when the window is not in front, and popping the window up.
 * All three follow the notification settings; the chime also waits for no
 * voice note to be recording or playing.
 */
import type { AppState } from "$lib/state/app-state.svelte";
import { errorText } from "$lib/utils/errors";
import { clipText } from "$lib/utils/text";
import type { ChatPorts } from "./ports";

export class Notifier {
  readonly #app: AppState;
  readonly #ports: ChatPorts;

  constructor(app: AppState, ports: ChatPorts) {
    this.#app = app;
    this.#ports = ports;
  }

  /** A message or a batch of files arrived from a peer. */
  messageArrived(peerId: string, body: string) {
    const { settings, logs } = this.#app;
    if (settings.notificationsEnabled) {
      // Never over a voice note being recorded (it would be in it) or played.
      if (!this.#ports.audioBusy()) this.#ports.playSound();
      if (!this.#ports.windowFocused()) {
        this.#ports
          .nativeNotification(this.#alias(peerId, "LanDrop"), body || "New message", {
            kind: "peer",
            peerId,
          })
          .catch((error) => logs.add("warn", `Notification unavailable: ${errorText(error)}`));
      }
    }
    if (settings.popOnReceive) void this.#ports.showWindow();
  }

  /** A peer reacted to a message we sent. Quiet while the user is looking at the app. */
  reactionArrived(peerId: string, emoji: string, preview: string) {
    if (!this.#app.settings.notificationsEnabled || this.#ports.windowFocused()) return;
    this.#ports
      .nativeNotification(
        this.#alias(peerId, "Someone"),
        `Reacted ${emoji} to “${clipText(preview, 60)}”`,
        { kind: "peer", peerId },
      )
      .catch(() => {});
  }

  #alias(peerId: string, fallback: string): string {
    return this.#app.devices.get(peerId)?.alias ?? fallback;
  }
}
