/**
 * A recorder environment for tests outside this folder: a microphone that is
 * granted (or refused) at once and a clock the test moves.
 */
import { TICK_MS, VoiceRecorder, type MediaRecorderLike } from "./recorder.svelte";

class FakeMediaRecorder implements MediaRecorderLike {
  state: "inactive" | "recording" | "paused" = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly mimeType: string;
  constructor(mimeType: string) {
    this.mimeType = mimeType;
  }
  start() {
    this.state = "recording";
  }
  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(["recorded audio"]) });
      this.onstop?.();
    });
  }
}

export function fakeRecorder(options: { refuse?: string } = {}) {
  let now = 0;
  let tick: (() => void) | null = null;
  const stream = { getTracks: () => [] } as unknown as MediaStream;
  const recorder = new VoiceRecorder({
    getUserMedia: async () => {
      if (options.refuse) throw Object.assign(new Error(options.refuse), { name: options.refuse });
      return stream;
    },
    createRecorder: (_stream, recorderOptions) =>
      new FakeMediaRecorder(recorderOptions.mimeType ?? ""),
    isTypeSupported: (type) => type === "audio/webm;codecs=opus",
    createMeter: () => ({ level: () => 0.5, close: () => {} }),
    now: () => now,
    every: (_ms, callback) => {
      tick = callback;
      return () => (tick = null);
    },
  });
  return {
    recorder,
    /** Let `ms` of recording pass. */
    advance(ms: number) {
      for (let passed = 0; passed < ms; passed += TICK_MS) {
        now += TICK_MS;
        tick?.();
      }
    },
  };
}
