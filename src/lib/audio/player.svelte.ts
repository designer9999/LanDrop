/**
 * The voice-note player: one audio element for the whole app, so only one
 * note plays at a time and starting another stops the first. Its state lives
 * here, not in a bubble, so a note keeps playing (and keeps its place) while
 * its bubble scrolls out of view and is rebuilt.
 *
 * A note is addressed by a key its bubble chooses (message and file) and
 * loaded from a source resolved only when it is first played.
 */
import { SvelteMap } from "svelte/reactivity";

export const PLAYBACK_RATES = [1, 1.5, 2] as const;
export type PlaybackRate = (typeof PLAYBACK_RATES)[number];

/** The part of HTMLAudioElement the player uses. */
export interface AudioElementLike {
  src: string;
  currentTime: number;
  readonly duration: number;
  playbackRate: number;
  preload: string;
  play(): Promise<void>;
  pause(): void;
  removeAttribute(name: string): void;
  load(): void;
  addEventListener(type: string, listener: () => void): void;
}

export interface PlayerEnvironment {
  createElement(): AudioElementLike;
  /** Call `frame` on every display frame until the returned function is called. */
  everyFrame(frame: () => void): () => void;
  /** Call `then` after `ms`, once. */
  after(ms: number, then: () => void): void;
}

/** How long a length is waited for before the note is shown without one. */
const PROBE_TIMEOUT_MS = 10_000;

/** A source and how to give it back once the player no longer needs it. */
export interface PlayerSource {
  url: string;
  release?: () => void;
}

export class VoicePlayer {
  /** The note loaded in the player, playing or not. */
  current = $state<string | null>(null);
  playing = $state(false);
  /** Where the current note is, in ms. */
  position = $state(0);
  rate = $state<PlaybackRate>(1);
  /** The current note could not be played. */
  failed = $state(false);

  /** Where the other notes were left. */
  readonly #positions = new SvelteMap<string, number>();
  /** Lengths the media element reported, for notes without voice metadata. */
  readonly #durations = new SvelteMap<string, number>();
  readonly #env: PlayerEnvironment;
  #element: AudioElementLike | null = null;
  #source: PlayerSource | null = null;
  #stopFrames: (() => void) | null = null;
  /** Bumped by every load, so a late source or play answer knows it is stale. */
  #load = 0;
  /** Lengths are read one note at a time. */
  #probes: Promise<void> = Promise.resolve();

  constructor(env: PlayerEnvironment) {
    this.#env = env;
  }

  isPlaying(key: string): boolean {
    return this.playing && this.current === key;
  }

  /** Where a note is, or was left, in ms. */
  positionOf(key: string): number {
    return key === this.current ? this.position : (this.#positions.get(key) ?? 0);
  }

  /** The length the media element reported for a note it has loaded (0 while unknown). */
  durationOf(key: string): number {
    return this.#durations.get(key) ?? 0;
  }

  /**
   * Read the length of a note that has no voice metadata (an ordinary audio
   * file) from its media, without playing it: one at a time, each once.
   */
  probe(key: string, source: () => Promise<PlayerSource | null>): Promise<void> {
    if (this.#durations.has(key)) return this.#probes;
    // Known to be asked for: an unknown length (0) until the media says.
    this.#durations.set(key, 0);
    this.#probes = this.#probes.then(async () => {
      const resolved = await source().catch(() => null);
      if (!resolved) return;
      const element = this.#env.createElement();
      element.preload = "metadata";
      await new Promise<void>((done) => {
        element.addEventListener("loadedmetadata", () => {
          const seconds = element.duration;
          if (Number.isFinite(seconds) && seconds > 0 && !this.#durations.get(key)) {
            this.#durations.set(key, Math.round(seconds * 1000));
          }
          done();
        });
        element.addEventListener("error", done);
        this.#env.after(PROBE_TIMEOUT_MS, done);
        element.src = resolved.url;
      });
      element.removeAttribute("src");
      element.load();
      resolved.release?.();
    });
    return this.#probes;
  }

  /** Play a note, or pause it when it is the one playing. */
  async toggle(key: string, source: () => Promise<PlayerSource | null>): Promise<void> {
    if (this.isPlaying(key)) this.pause();
    else await this.play(key, source);
  }

  async play(key: string, source: () => Promise<PlayerSource | null>): Promise<void> {
    const element = this.#ensureElement();
    if (this.current !== key) {
      this.#unload();
      this.current = key;
      this.position = this.#positions.get(key) ?? 0;
      this.failed = false;
      const load = ++this.#load;
      const resolved = await source().catch(() => null);
      if (load !== this.#load) {
        resolved?.release?.();
        return;
      }
      if (!resolved) {
        this.failed = true;
        return;
      }
      this.#source = resolved;
      element.src = resolved.url;
      element.currentTime = this.position / 1000;
    }
    element.playbackRate = this.rate;
    const load = this.#load;
    try {
      await element.play();
    } catch {
      // Refused (no user gesture) or unplayable.
      if (load === this.#load) {
        this.playing = false;
        this.failed = true;
      }
      return;
    }
    if (load !== this.#load) return;
    this.playing = true;
    this.#stopFrames?.();
    this.#stopFrames = this.#env.everyFrame(() => this.#follow());
  }

  pause(): void {
    this.#element?.pause();
    this.#follow();
    this.#stopped();
  }

  /** Move a note to `ms`: the playing one at once, another for when it plays. */
  seek(key: string, ms: number): void {
    const position = Math.max(0, ms);
    if (key === this.current && this.#element && this.#source) {
      this.#element.currentTime = position / 1000;
      this.position = position;
    } else if (key === this.current) {
      this.position = position;
    } else {
      this.#positions.set(key, position);
    }
  }

  /** 1× → 1.5× → 2× → 1×, for every note. */
  cycleRate(): void {
    const index = PLAYBACK_RATES.indexOf(this.rate);
    this.rate = PLAYBACK_RATES[(index + 1) % PLAYBACK_RATES.length];
    if (this.#element) this.#element.playbackRate = this.rate;
  }

  /** Stop and forget a note, for example when its message is deleted. */
  forget(key: string): void {
    this.#positions.delete(key);
    if (this.current === key) {
      this.#unload();
      this.current = null;
      this.position = 0;
    }
  }

  #ensureElement(): AudioElementLike {
    if (this.#element) return this.#element;
    const element = this.#env.createElement();
    element.preload = "auto";
    element.addEventListener("ended", () => {
      // Back to the start, as a finished voice note is in every messenger.
      this.#stopped();
      this.position = 0;
      if (this.current) this.#positions.delete(this.current);
      element.currentTime = 0;
    });
    element.addEventListener("pause", () => {
      if (this.playing) this.pause();
    });
    element.addEventListener("loadedmetadata", () => {
      const seconds = element.duration;
      if (this.current && Number.isFinite(seconds) && seconds > 0) {
        this.#durations.set(this.current, Math.round(seconds * 1000));
      }
    });
    element.addEventListener("error", () => {
      if (!this.current) return;
      this.#stopped();
      this.failed = true;
    });
    this.#element = element;
    return element;
  }

  /** Read the element's position into state. */
  #follow() {
    if (this.#element && this.current && this.#source) {
      this.position = this.#element.currentTime * 1000;
    }
  }

  #stopped() {
    this.playing = false;
    this.#stopFrames?.();
    this.#stopFrames = null;
  }

  /** Leave the current note: remember where it was and let its source go. */
  #unload() {
    this.#load += 1;
    if (this.current !== null) {
      this.#follow();
      if (this.position > 0) this.#positions.set(this.current, this.position);
    }
    this.#stopped();
    const element = this.#element;
    if (element && this.#source) {
      element.pause();
      element.removeAttribute("src");
      element.load();
    }
    this.#source?.release?.();
    this.#source = null;
  }
}

/** The player's view of this webview. */
export function browserPlayerEnvironment(): PlayerEnvironment {
  return {
    createElement: () => new Audio(),
    everyFrame: (frame) => {
      let handle = requestAnimationFrame(function next() {
        frame();
        handle = requestAnimationFrame(next);
      });
      return () => cancelAnimationFrame(handle);
    },
    after: (ms, then) => void setTimeout(then, ms),
  };
}

let instance: VoicePlayer | null = null;

/** The app's one player. */
export function getVoicePlayer(): VoicePlayer {
  instance ??= new VoicePlayer(browserPlayerEnvironment());
  return instance;
}
