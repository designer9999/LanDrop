/**
 * Saves the app state shortly after it changes, and at once when the window
 * loses focus or closes. Nothing is ever saved before the stored state has
 * been read: a file that could not be read must not be replaced.
 */
import type { PersistedAppState } from "$lib/state/model";

export interface AutosaveDeps {
  /** The state as it would be saved now. Read inside an effect, so it is tracked. */
  snapshot: () => PersistedAppState;
  save: (snapshot: PersistedAppState) => Promise<void>;
  onError: (error: unknown) => void;
  /** How long a change waits for further changes before it is written. */
  delayMs?: number;
}

export class Autosave {
  /**
   * True once the saved state has been read (or found absent). It stays false
   * when the read failed, and nothing is written for the rest of the session.
   */
  ready = $state(false);
  #saved = "";
  #timer: ReturnType<typeof setTimeout> | undefined;
  readonly #deps: AutosaveDeps;

  constructor(deps: AutosaveDeps) {
    this.#deps = deps;
  }

  /**
   * The stored state has been read and applied: what is in memory now is what
   * is on disk. `readable` is false when the read failed.
   */
  begin(readable: boolean) {
    this.#saved = JSON.stringify(this.#deps.snapshot());
    this.ready = readable;
  }

  /** Schedule a save if the state differs from what was last written. Run it in an effect. */
  check() {
    if (!this.ready) return;
    const snapshot = this.#deps.snapshot();
    const serialized = JSON.stringify(snapshot);
    if (serialized === this.#saved) return;

    this.#saved = serialized;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#deps.save(snapshot).catch(this.#deps.onError);
    }, this.#deps.delayMs ?? 300);
  }

  /** Write the current state now, ahead of a pending save. Rejects when the write fails. */
  async flush(): Promise<void> {
    clearTimeout(this.#timer);
    if (!this.ready) return;
    await this.#deps.save(this.#deps.snapshot());
  }

  /** Drop a pending save without writing it. */
  cancel() {
    clearTimeout(this.#timer);
  }
}

/**
 * Run an autosave for the life of the calling component: follow state changes,
 * and flush when the window is hidden or closed.
 */
export function useAutosave(autosave: Autosave): void {
  $effect(() => autosave.check());
  $effect(() => {
    // Best effort: there is nobody left to tell when the window is going away.
    const flush = () => void autosave.flush().catch(() => {});
    window.addEventListener("blur", flush);
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("blur", flush);
      window.removeEventListener("beforeunload", flush);
      autosave.cancel();
    };
  });
}
