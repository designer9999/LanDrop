/**
 * Keeps the history database in step with the message list. Every change to
 * the list is reduced to what it changed (history-diff.ts); changes are
 * gathered for a short moment and written together in one transaction, one
 * write at a time. A write that fails is kept, reported and tried again, with
 * whatever changed since on top; nothing is dropped. Nothing is written before
 * the stored history has been read: a history that could not be read must not
 * be written to.
 */
import type { MessageEntry } from "$lib/state/model";
import { diffMessages } from "./history-diff";
import { isStorable, storedMessage } from "./sanitize";

export interface HistoryWriterDeps {
  /** One transaction: `deletes` removed, then `upserts` stored. */
  apply: (upserts: MessageEntry[], deletes: string[]) => Promise<void>;
  /** A write failed and will be tried again. `attempt` counts the failures in a row. */
  onError: (error: unknown, attempt: number) => void;
  /** Writes succeed again after failing. */
  onRecovered?: () => void;
  /** A message the database would refuse (larger than it accepts): shown, but not stored. */
  onUnstorable?: (message: MessageEntry) => void;
  /** How long the first change waits for others to join its write. */
  delayMs?: number;
  /** How long to wait before trying again after `attempt` failures in a row. */
  retryMs?: (attempt: number) => number;
}

/** The first change of a quiet moment is on disk within this time. */
export const HISTORY_WRITE_DELAY_MS = 250;

/** 1 s, 2 s, 4 s … up to 30 s between attempts. */
function backoff(attempt: number): number {
  return Math.min(30_000, 1000 * 2 ** (attempt - 1));
}

export class HistoryWriter {
  #ready = false;
  /** What is not written yet, by id: the message to store, or null to delete it. Only the latest change of an id counts. */
  #pending = new Map<string, MessageEntry | null>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** The write in flight. */
  #writing: Promise<void> | null = null;
  #failures = 0;
  readonly #deps: HistoryWriterDeps;

  constructor(deps: HistoryWriterDeps) {
    this.#deps = deps;
  }

  /** The stored history has been read and is what the list holds now: from here on, changes are written. */
  begin() {
    this.#ready = true;
  }

  get ready(): boolean {
    return this.#ready;
  }

  /** Messages with a change not yet written. */
  get pending(): number {
    return this.#pending.size;
  }

  /** The message list changed from `previous` to `next`. Cheap: called on every change. */
  record(previous: readonly MessageEntry[], next: readonly MessageEntry[]) {
    if (!this.#ready) return;
    const { upserts, deletes } = diffMessages(previous, next);
    if (upserts.length === 0 && deletes.length === 0) return;
    for (const id of deletes) this.#pending.set(id, null);
    for (const entry of upserts) this.#pending.set(entry.id, entry);
    this.#schedule(this.#deps.delayMs ?? HISTORY_WRITE_DELAY_MS);
  }

  /** Write everything pending now, after the write in flight. Rejects when the write fails; it stays queued. */
  async flush(): Promise<void> {
    if (!this.#ready) return;
    this.#clearTimer();
    await this.#drain();
  }

  /** Stop the timer, keeping what is pending for the next flush. */
  cancel() {
    this.#clearTimer();
  }

  /** A write is due already (or a retry is waiting): a new change joins it. */
  #schedule(ms: number) {
    if (this.#timer !== undefined) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      // A failure is reported, and retried, where the write happens.
      this.#drain().catch(() => {});
    }, ms);
  }

  #clearTimer() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  async #drain(): Promise<void> {
    // One write at a time; its failure is its own caller's to report.
    while (this.#writing) await this.#writing.catch(() => {});
    if (this.#pending.size === 0) return;
    const batch = this.#pending;
    this.#pending = new Map();
    const writing = this.#write(batch);
    this.#writing = writing;
    try {
      await writing;
    } finally {
      if (this.#writing === writing) this.#writing = null;
    }
  }

  async #write(batch: Map<string, MessageEntry | null>): Promise<void> {
    const upserts: MessageEntry[] = [];
    const deletes: string[] = [];
    for (const [id, entry] of batch) {
      if (entry === null) {
        deletes.push(id);
        continue;
      }
      const stored = storedMessage(entry);
      if (stored && isStorable(stored)) {
        upserts.push(stored);
      } else {
        // Sent, it would make the database refuse the whole write, every time.
        batch.delete(id);
        this.#deps.onUnstorable?.(entry);
      }
    }
    if (upserts.length === 0 && deletes.length === 0) return;
    try {
      await this.#deps.apply(upserts, deletes);
    } catch (error) {
      // Put the batch back under anything that changed since: the newer change wins.
      for (const [id, entry] of batch) {
        if (!this.#pending.has(id)) this.#pending.set(id, entry);
      }
      this.#failures += 1;
      this.#deps.onError(error, this.#failures);
      this.#clearTimer();
      this.#schedule((this.#deps.retryMs ?? backoff)(this.#failures));
      throw error;
    }
    if (this.#failures > 0) {
      this.#failures = 0;
      this.#deps.onRecovered?.();
    }
  }
}
