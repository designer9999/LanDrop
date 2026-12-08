/**
 * Which transfers are running and how far along each is: per-message byte
 * progress with a smoothed rate, the one shared indicator for peers that send
 * no message ID, and whether anything is in flight at all.
 */
import { SvelteMap } from "svelte/reactivity";
import type { TransferProgress } from "$lib/platform/types";
import type { MessageEntry, MessageProgress } from "$lib/state/model";

/** Transfers from 1.8 peers carry no message ID; they share one global indicator. */
export interface LegacyTransfer {
  direction: "send" | "receive";
  bytes: number;
  total: number;
  currentFile?: string;
}

export interface ProgressTrackerDeps {
  /** The message a transfer belongs to, while it is in the history. */
  message: (id: string) => MessageEntry | undefined;
  /** Monotonic milliseconds. */
  now: () => number;
}

/** A new rate sample is taken at most this often. */
const SAMPLE_INTERVAL_MS = 400;
/** Weight of the newest sample in the smoothed rate. */
const RATE_SMOOTHING = 0.4;

export class ProgressTracker {
  /** Live attachment progress, keyed by message ID. */
  readonly progress = new SvelteMap<string, MessageProgress>();
  legacy = $state<LegacyTransfer | null>(null);

  #activeSends = $state(0);
  #activeReceives = $state(0);
  // Plain Map on purpose: rate-sampling bookkeeping, never rendered.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  #samples = new Map<string, { bytes: number; at: number }>();
  readonly #deps: ProgressTrackerDeps;

  constructor(deps: ProgressTrackerDeps) {
    this.#deps = deps;
  }

  /** A send (text or files) is in flight. */
  get sending(): boolean {
    return this.#activeSends > 0;
  }

  /** Files are arriving from a peer. */
  get receiving(): boolean {
    return this.#activeReceives > 0;
  }

  /** Something is being sent or received (an app update must wait for it). */
  get busy(): boolean {
    return this.sending || this.receiving;
  }

  sendStarted() {
    this.#activeSends += 1;
  }

  /** The send of a message ended, however it went: its progress goes with it. */
  sendEnded(messageId: string) {
    this.#activeSends = Math.max(0, this.#activeSends - 1);
    this.forget(messageId);
  }

  /** Drop a message's progress: its transfer ended, or the message is gone. */
  forget(messageId: string) {
    this.progress.delete(messageId);
    this.#samples.delete(messageId);
  }

  /** Take one progress event from the backend. */
  handle(event: TransferProgress) {
    const ended = event.phase === "done" || event.phase === "error";
    if (event.direction === "receive") {
      if (event.phase === "start") this.#activeReceives += 1;
      if (ended) this.#activeReceives = Math.max(0, this.#activeReceives - 1);
    }

    const id = event.message_id ?? null;
    const bytes = event.sent_bytes ?? event.received_bytes ?? 0;
    const total = event.total_bytes ?? 0;

    if (!id) {
      // A 1.8 peer: one shared indicator.
      if (!ended) {
        this.legacy = { direction: event.direction, bytes, total, currentFile: event.current_file };
      } else if (!this.legacy || this.legacy.direction === event.direction) {
        this.legacy = null;
      }
      return;
    }

    if (ended || !this.#inFlight(event, id)) {
      this.forget(id);
      return;
    }

    this.progress.set(id, {
      bytes,
      total,
      files: event.sent_files ?? event.received_files ?? 0,
      totalFiles: event.total_files ?? 0,
      rateBps: this.#rate(id, bytes),
    });
  }

  /**
   * Progress only counts for the message whose transfer is still running: our
   * own message while it is sending, or that peer's message while it is being
   * received. An event delivered after the transfer ended — or naming a
   * message in someone else's conversation — would otherwise leave a progress
   * bar that nothing ever removes.
   */
  #inFlight(event: TransferProgress, id: string): boolean {
    const message = this.#deps.message(id);
    if (!message) return false;
    if (event.direction === "send") {
      return message.direction === "sent" && message.status === "sending";
    }
    return (
      message.direction === "received" &&
      message.status === "receiving" &&
      (!event.peer_id || message.peerId === event.peer_id)
    );
  }

  /** Bytes per second, smoothed over samples taken no more often than the interval. */
  #rate(id: string, bytes: number): number | undefined {
    const now = this.#deps.now();
    const sample = this.#samples.get(id);
    let rateBps = this.progress.get(id)?.rateBps;
    if (!sample) {
      this.#samples.set(id, { bytes, at: now });
    } else if (now - sample.at >= SAMPLE_INTERVAL_MS) {
      const instant = ((bytes - sample.bytes) * 1000) / (now - sample.at);
      if (instant >= 0) {
        rateBps = rateBps ? rateBps * (1 - RATE_SMOOTHING) + instant * RATE_SMOOTHING : instant;
      }
      this.#samples.set(id, { bytes, at: now });
    }
    return rateBps;
  }
}
