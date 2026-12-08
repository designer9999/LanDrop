/**
 * The voice recorder: one for the app, so a recording outlives the composer
 * that started it (the composer is rebuilt for every conversation).
 *
 *   idle → requesting → recording ⇄ paused → stopping → ready → idle
 *                    ↘ error                           ↘ idle (too short)
 *
 * The microphone is held only while recording or paused: every way out of
 * those states (stop, discard, an error, the track ending, a permission that
 * arrives after the start was cancelled) releases it. Duration is the
 * recorder's own clock: the time spent recording, without pauses.
 */
import {
  MAX_RECORDING_MS,
  MIN_RECORDING_MS,
  microphoneProblem,
  pickRecordingFormat,
  type MicrophoneProblem,
  type RecordingFormat,
} from "./voice";
import { encodeWaveform, levelFromSamples, reduceLevels } from "./waveform";

export type RecorderPhase =
  "idle" | "requesting" | "recording" | "paused" | "stopping" | "ready" | "error";

/** A finished recording, not yet saved anywhere. */
export interface VoiceRecording {
  /** The conversation it was started in. */
  peerId: string;
  blob: Blob;
  mimeType: string;
  durationMs: number;
  /** Base64 bars (waveform.ts). */
  waveform: string;
}

/** The part of MediaRecorder the recorder uses. */
export interface MediaRecorderLike {
  readonly state: "inactive" | "recording" | "paused";
  readonly mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((event: unknown) => void) | null;
  start(timeslice?: number): void;
  stop(): void;
  pause?(): void;
  resume?(): void;
}

/** The loudness of the microphone, now. */
export interface LevelMeter {
  level(): number;
  close(): void;
}

/** Everything the recorder needs from the webview; tests supply fakes. */
export interface RecorderEnvironment {
  /** Null where the webview cannot capture audio. */
  getUserMedia: ((constraints: MediaStreamConstraints) => Promise<MediaStream>) | null;
  /** Null where there is no MediaRecorder. */
  createRecorder:
    ((stream: MediaStream, options: MediaRecorderOptions) => MediaRecorderLike) | null;
  isTypeSupported(mimeType: string): boolean;
  createMeter(stream: MediaStream): LevelMeter | null;
  now(): number;
  /** Call `tick` every `ms` until the returned function is called. */
  every(ms: number, tick: () => void): () => void;
}

/** How often the clock and the level are read. */
export const TICK_MS = 100;
/** Levels the live waveform can show; older ones only feed the final waveform. */
export const LIVE_LEVELS = 120;
/** Recorded data is collected in slices, so an unexpected end keeps what came before. */
const TIMESLICE_MS = 1000;

const CONSTRAINTS: MediaStreamConstraints = {
  audio: {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  },
};

export class VoiceRecorder {
  phase = $state<RecorderPhase>("idle");
  /** The conversation the current recording belongs to. */
  peerId = $state<string | null>(null);
  /** Recorded time so far, without pauses. */
  elapsedMs = $state(0);
  /** The newest levels (0 to 1), oldest first, for the live waveform. */
  live = $state.raw<readonly number[]>([]);
  /** The recording stopped by itself at the limit. */
  limitReached = $state(false);
  /** Why the last start or recording failed. */
  problem = $state<MicrophoneProblem | null>(null);
  /** The finished recording, while ready. */
  recording = $state.raw<VoiceRecording | null>(null);
  /** This webview's recorder can pause and resume. */
  canPause = $state(false);

  readonly #env: RecorderEnvironment;
  readonly #format: RecordingFormat | null;
  #stream: MediaStream | null = null;
  #recorder: MediaRecorderLike | null = null;
  #meter: LevelMeter | null = null;
  #stopTicking: (() => void) | null = null;
  #chunks: Blob[] = [];
  #levels: number[] = [];
  /** Recorded time before the current stretch, and when that stretch began. */
  #banked = 0;
  #since = 0;
  /** Bumped by every start and every abandon, so a late answer knows it is stale. */
  #attempt = 0;
  #stopped: Promise<VoiceRecording | null> | null = null;
  #settleStop: (() => void) | null = null;

  constructor(env: RecorderEnvironment) {
    this.#env = env;
    this.#format = env.createRecorder
      ? pickRecordingFormat((type) => env.isTypeSupported(type))
      : null;
  }

  /** Whether this webview can record audio at all. */
  get available(): boolean {
    return this.#env.getUserMedia !== null && this.#format !== null;
  }

  /** Recording, or about to: the microphone is, or will be, in use. */
  get active(): boolean {
    return (
      this.phase === "requesting" ||
      this.phase === "recording" ||
      this.phase === "paused" ||
      this.phase === "stopping"
    );
  }

  /** Holding a recording for a conversation: active, or finished and not yet handed on. */
  get engaged(): boolean {
    return this.active || this.phase === "ready";
  }

  /** The format recordings are made in, or null when none can be. */
  get format(): RecordingFormat | null {
    return this.#format;
  }

  /** Ask for the microphone and start recording for a conversation. */
  async start(peerId: string): Promise<void> {
    if (this.engaged) return;
    const format = this.#format;
    const getUserMedia = this.#env.getUserMedia;
    const createRecorder = this.#env.createRecorder;
    if (!format || !getUserMedia || !createRecorder) {
      this.#fail("unavailable");
      return;
    }
    const attempt = ++this.#attempt;
    this.#reset();
    this.peerId = peerId;
    this.phase = "requesting";
    let stream: MediaStream;
    try {
      stream = await getUserMedia(CONSTRAINTS);
    } catch (error) {
      if (attempt === this.#attempt) this.#fail(microphoneProblem(error));
      return;
    }
    // Cancelled while the permission was being asked: let the microphone go at once.
    if (attempt !== this.#attempt) {
      releaseStream(stream);
      return;
    }
    this.#stream = stream;
    let recorder: MediaRecorderLike;
    try {
      recorder = createRecorder(stream, {
        mimeType: format.mimeType,
        audioBitsPerSecond: format.audioBitsPerSecond,
      });
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) this.#chunks.push(event.data);
      };
      recorder.onstop = () => this.#recorderStopped();
      recorder.onerror = () => this.#fail("failed");
      recorder.start(TIMESLICE_MS);
    } catch (error) {
      this.#fail(microphoneProblem(error));
      return;
    }
    this.#recorder = recorder;
    this.canPause = typeof recorder.pause === "function" && typeof recorder.resume === "function";
    for (const track of stream.getTracks()) {
      // The device went away, or the system took it (Android in the background).
      track.addEventListener("ended", () => void this.stop());
    }
    this.#meter = this.#env.createMeter(stream);
    this.#banked = 0;
    this.#since = this.#env.now();
    this.phase = "recording";
    this.#stopTicking = this.#env.every(TICK_MS, () => this.#tick());
  }

  pause(): void {
    if (this.phase !== "recording" || !this.canPause) return;
    this.#recorder?.pause?.();
    this.#bank();
    this.phase = "paused";
  }

  resume(): void {
    if (this.phase !== "paused") return;
    this.#recorder?.resume?.();
    this.#since = this.#env.now();
    this.phase = "recording";
  }

  /**
   * Finish the recording: ready with the result, or back to idle (and null)
   * when it is shorter than half a second or never started. Asking again
   * while it finishes gets the same answer.
   */
  stop(): Promise<VoiceRecording | null> {
    if (this.#stopped) return this.#stopped;
    if (this.phase === "ready") return Promise.resolve(this.recording);
    if (this.phase === "requesting") {
      this.#abandon();
      return Promise.resolve(null);
    }
    if (this.phase !== "recording" && this.phase !== "paused") return Promise.resolve(null);
    return this.#finish(false);
  }

  /** Stop and throw the recording away. */
  discard(): void {
    this.#abandon();
  }

  /** Hand on the finished recording and go back to idle. */
  take(): VoiceRecording | null {
    const recording = this.phase === "ready" ? this.recording : null;
    if (this.phase === "ready" || this.phase === "error") this.#abandon();
    return recording;
  }

  #finish(limitReached: boolean): Promise<VoiceRecording | null> {
    if (this.phase === "recording") this.#bank();
    this.phase = "stopping";
    this.limitReached = limitReached;
    this.#stopTicking?.();
    this.#stopTicking = null;
    const attempt = this.#attempt;
    const recorder = this.#recorder;
    const done = new Promise<void>((resolve) => (this.#settleStop = resolve));
    this.#stopped = done.then(() => this.#result(attempt));
    // The recorder's stop event, after its last data, settles `done`. One
    // that is already inactive is stopping on its own and its event follows.
    if (!recorder) this.#recorderStopped();
    else if (recorder.state !== "inactive") recorder.stop();
    return this.#stopped;
  }

  /** The recorder has delivered its last data, asked to or not. */
  #recorderStopped() {
    if (!this.#settleStop && (this.phase === "recording" || this.phase === "paused")) {
      // It ended on its own (the track ended first): finish with what there is.
      void this.#finish(false);
    }
    const settle = this.#settleStop;
    this.#settleStop = null;
    settle?.();
  }

  #result(attempt: number): VoiceRecording | null {
    // Discarded or failed while it stopped: that has cleaned up already.
    if (attempt !== this.#attempt || this.phase !== "stopping") return null;
    this.#stopped = null;
    const durationMs = Math.min(this.#banked, MAX_RECORDING_MS);
    const mimeType = this.#recorder?.mimeType || this.#format?.mimeType || "";
    const peerId = this.peerId;
    const chunks = this.#chunks;
    const waveform = encodeWaveform(reduceLevels(this.#levels));
    this.#release();
    if (!peerId || durationMs < MIN_RECORDING_MS || chunks.length === 0) {
      this.#reset();
      return null;
    }
    const recording: VoiceRecording = {
      peerId,
      blob: new Blob(chunks, { type: mimeType }),
      mimeType,
      durationMs,
      waveform,
    };
    this.recording = recording;
    this.phase = "ready";
    return recording;
  }

  #tick() {
    if (this.phase !== "recording") return;
    const elapsed = this.#banked + (this.#env.now() - this.#since);
    this.elapsedMs = Math.min(elapsed, MAX_RECORDING_MS);
    const level = this.#meter?.level() ?? 0;
    this.#levels.push(level);
    this.live = [...this.live.slice(-(LIVE_LEVELS - 1)), level];
    if (elapsed >= MAX_RECORDING_MS) void this.#finish(true);
  }

  /** Add the stretch recorded since the last start or resume. */
  #bank() {
    this.#banked += this.#env.now() - this.#since;
    this.#since = this.#env.now();
    this.elapsedMs = Math.min(this.#banked, MAX_RECORDING_MS);
  }

  #fail(problem: MicrophoneProblem) {
    this.#abandon();
    this.problem = problem;
    this.phase = "error";
  }

  /** Back to idle from anywhere, dropping whatever was recorded. */
  #abandon() {
    this.#attempt += 1;
    const settle = this.#settleStop;
    this.#settleStop = null;
    this.#stopped = null;
    this.#release();
    this.#reset();
    // A stop that was under way answers null.
    settle?.();
  }

  #release() {
    this.#stopTicking?.();
    this.#stopTicking = null;
    const recorder = this.#recorder;
    this.#recorder = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      if (recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // Already stopping.
        }
      }
    }
    this.#meter?.close();
    this.#meter = null;
    if (this.#stream) releaseStream(this.#stream);
    this.#stream = null;
  }

  #reset() {
    this.phase = "idle";
    this.peerId = null;
    this.elapsedMs = 0;
    this.live = [];
    this.limitReached = false;
    this.problem = null;
    this.recording = null;
    this.canPause = false;
    this.#chunks = [];
    this.#levels = [];
    this.#banked = 0;
  }
}

function releaseStream(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

/** The recorder's view of this webview. */
export function browserRecorderEnvironment(): RecorderEnvironment {
  const media = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
  const Recorder = typeof MediaRecorder === "undefined" ? undefined : MediaRecorder;
  return {
    getUserMedia: media?.getUserMedia ? (constraints) => media.getUserMedia(constraints) : null,
    // Its handlers take the DOM's event types, which carry what the recorder reads.
    createRecorder: Recorder
      ? (stream, options) => new Recorder(stream, options) as unknown as MediaRecorderLike
      : null,
    isTypeSupported: (type) => Recorder?.isTypeSupported?.(type) ?? false,
    createMeter: analyserMeter,
    now: () => performance.now(),
    every: (ms, tick) => {
      const timer = setInterval(tick, ms);
      return () => clearInterval(timer);
    },
  };
}

/** The microphone's level through an AnalyserNode; none where Web Audio is missing. */
function analyserMeter(stream: MediaStream): LevelMeter | null {
  try {
    const context = new AudioContext();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    void context.resume().catch(() => {});
    return {
      level: () => {
        analyser.getByteTimeDomainData(samples);
        return levelFromSamples(samples);
      },
      close: () => {
        source.disconnect();
        void context.close().catch(() => {});
      },
    };
  } catch {
    return null;
  }
}

let instance: VoiceRecorder | null = null;

/** The app's one recorder. */
export function getVoiceRecorder(): VoiceRecorder {
  instance ??= new VoiceRecorder(browserRecorderEnvironment());
  return instance;
}
