import { describe, expect, it, vi } from "vitest";
import {
  LIVE_LEVELS,
  TICK_MS,
  VoiceRecorder,
  type MediaRecorderLike,
  type RecorderEnvironment,
} from "./recorder.svelte";
import { MAX_RECORDING_MS } from "./voice";
import { decodeWaveform } from "./waveform";

/** A MediaRecorder that delivers its data and its stop event when the test says. */
class FakeRecorder implements MediaRecorderLike {
  state: "inactive" | "recording" | "paused" = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly mimeType: string;
  readonly options: MediaRecorderOptions;
  stopCalls = 0;

  constructor(options: MediaRecorderOptions) {
    this.options = options;
    this.mimeType = options.mimeType ?? "";
  }
  start() {
    this.state = "recording";
  }
  pause() {
    this.state = "paused";
  }
  resume() {
    this.state = "recording";
  }
  /** Like the real one: the last data, then the stop event, a moment later. */
  stop() {
    this.stopCalls += 1;
    if (this.state === "inactive") return;
    this.state = "inactive";
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(["tail"]) });
      this.onstop?.();
    });
  }
  data(text: string) {
    this.ondataavailable?.({ data: new Blob([text]) });
  }
}

class FakeTrack extends EventTarget {
  stopped = false;
  stop() {
    this.stopped = true;
  }
}

function fakeStream() {
  const track = new FakeTrack();
  return { track, stream: { getTracks: () => [track] } as unknown as MediaStream };
}

function setup(
  options: {
    supported?: string[];
    permission?: () => Promise<MediaStream>;
    noMedia?: boolean;
  } = {},
) {
  let now = 0;
  let tick: (() => void) | null = null;
  const recorders: FakeRecorder[] = [];
  const { track, stream } = fakeStream();
  const meterClosed = vi.fn();
  let level = 0.5;
  const env: RecorderEnvironment = {
    getUserMedia: options.noMedia ? null : (options.permission ?? (async () => stream)),
    createRecorder: (_stream, recorderOptions) => {
      const recorder = new FakeRecorder(recorderOptions);
      recorders.push(recorder);
      return recorder;
    },
    isTypeSupported: (type) =>
      (options.supported ?? ["audio/mp4;codecs=mp4a.40.2", "audio/webm;codecs=opus"]).includes(
        type,
      ),
    createMeter: () => ({ level: () => level, close: meterClosed }),
    now: () => now,
    every: (_ms, callback) => {
      tick = callback;
      return () => (tick = null);
    },
  };
  const recorder = new VoiceRecorder(env);
  return {
    recorder,
    track,
    recorders,
    meterClosed,
    /** Let `ms` of recording pass, a tick at a time. */
    advance(ms: number) {
      for (let passed = 0; passed < ms; passed += TICK_MS) {
        now += TICK_MS;
        tick?.();
      }
    },
    setLevel(value: number) {
      level = value;
    },
    ticking: () => tick !== null,
  };
}

describe("VoiceRecorder", () => {
  it("says whether this webview can record, and in which format", () => {
    expect(setup().recorder.available).toBe(true);
    expect(setup().recorder.format?.mimeType).toBe("audio/mp4;codecs=mp4a.40.2");
    expect(setup({ supported: ["audio/webm;codecs=opus"] }).recorder.format?.extension).toBe(
      "weba",
    );
    expect(setup({ supported: [] }).recorder.available).toBe(false);
    expect(setup({ noMedia: true }).recorder.available).toBe(false);
  });

  it("records, then stops with the recording and releases the microphone", async () => {
    const { recorder, track, recorders, meterClosed, advance, ticking } = setup();
    const started = recorder.start("laptop");
    expect(recorder.phase).toBe("requesting");
    expect(recorder.active).toBe(true);
    await started;
    expect(recorder.phase).toBe("recording");
    expect(recorder.peerId).toBe("laptop");
    expect(recorders[0].options).toEqual({
      mimeType: "audio/mp4;codecs=mp4a.40.2",
      audioBitsPerSecond: 64_000,
    });

    recorders[0].data("head");
    advance(2000);
    expect(recorder.elapsedMs).toBe(2000);
    expect(recorder.live).toHaveLength(20);

    const recording = await recorder.stop();
    expect(recording).toMatchObject({
      peerId: "laptop",
      mimeType: "audio/mp4;codecs=mp4a.40.2",
      durationMs: 2000,
    });
    expect(await recording?.blob.text()).toBe("headtail");
    expect(decodeWaveform(recording?.waveform)).toHaveLength(48);
    expect(recorder.phase).toBe("ready");
    expect(recorder.recording).toBe(recording);
    expect(track.stopped).toBe(true);
    expect(meterClosed).toHaveBeenCalled();
    expect(ticking()).toBe(false);

    expect(recorder.take()).toBe(recording);
    expect(recorder.phase).toBe("idle");
    expect(recorder.recording).toBeNull();
  });

  it("counts only recorded time: a pause stops the clock", async () => {
    const { recorder, recorders, advance } = setup();
    await recorder.start("laptop");
    advance(1000);
    expect(recorder.canPause).toBe(true);
    recorder.pause();
    expect(recorder.phase).toBe("paused");
    expect(recorders[0].state).toBe("paused");
    advance(5000);
    recorder.resume();
    expect(recorders[0].state).toBe("recording");
    advance(500);
    expect((await recorder.stop())?.durationMs).toBe(1500);
  });

  it("discards a recording shorter than half a second without a word", async () => {
    const { recorder, track, advance } = setup();
    await recorder.start("laptop");
    advance(400);
    expect(await recorder.stop()).toBeNull();
    expect(recorder.phase).toBe("idle");
    expect(recorder.problem).toBeNull();
    expect(track.stopped).toBe(true);
  });

  it("stops by itself at the limit and keeps the recording ready to send", async () => {
    const { recorder, recorders, advance } = setup();
    await recorder.start("laptop");
    recorders[0].data("x");
    advance(MAX_RECORDING_MS + 1000);
    expect(recorder.phase).toBe("stopping");
    const recording = await recorder.stop();
    expect(recording?.durationMs).toBe(MAX_RECORDING_MS);
    expect(recorder.phase).toBe("ready");
    expect(recorder.limitReached).toBe(true);
  });

  it("throws a discarded recording away and releases everything", async () => {
    const { recorder, track, meterClosed, advance, ticking } = setup();
    await recorder.start("laptop");
    advance(3000);
    recorder.discard();
    expect(recorder.phase).toBe("idle");
    expect(recorder.peerId).toBeNull();
    expect(track.stopped).toBe(true);
    expect(meterClosed).toHaveBeenCalled();
    expect(ticking()).toBe(false);
  });

  it("answers a stop and a discard made during the same stop", async () => {
    const { recorder, advance } = setup();
    await recorder.start("laptop");
    advance(2000);
    const first = recorder.stop();
    expect(recorder.stop()).toBe(first);
    recorder.discard();
    expect(await first).toBeNull();
    expect(recorder.phase).toBe("idle");
  });

  it("lets go of a microphone granted after the start was cancelled", async () => {
    let grant!: (stream: MediaStream) => void;
    const { track, stream } = fakeStream();
    const { recorder, recorders } = setup({
      permission: () => new Promise<MediaStream>((resolve) => (grant = resolve)),
    });
    const started = recorder.start("laptop");
    expect(await recorder.stop()).toBeNull();
    expect(recorder.phase).toBe("idle");
    grant(stream);
    await started;
    expect(track.stopped).toBe(true);
    expect(recorders).toHaveLength(0);
    expect(recorder.phase).toBe("idle");
  });

  it("reports a refused permission and holds nothing", async () => {
    const { recorder } = setup({
      permission: async () => {
        throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
      },
    });
    await recorder.start("laptop");
    expect(recorder.phase).toBe("error");
    expect(recorder.problem).toBe("denied");
    expect(recorder.active).toBe(false);
    expect(recorder.take()).toBeNull();
    expect(recorder.phase).toBe("idle");
  });

  it("says when there is nothing to record with", async () => {
    const { recorder } = setup({ noMedia: true });
    await recorder.start("laptop");
    expect(recorder.problem).toBe("unavailable");
  });

  it("keeps what was recorded when the microphone goes away", async () => {
    const { recorder, recorders, track, advance } = setup();
    await recorder.start("laptop");
    recorders[0].data("before");
    advance(1500);
    // The system takes the microphone: the track ends, the recorder stops itself.
    recorders[0].stop();
    track.dispatchEvent(new Event("ended"));
    await vi.waitFor(() => expect(recorder.phase).toBe("ready"));
    expect(recorder.recording?.durationMs).toBe(1500);
    expect(await recorder.recording?.blob.text()).toBe("beforetail");
  });

  it("fails cleanly when the recorder reports an error", async () => {
    const { recorder, recorders, track, advance } = setup();
    await recorder.start("laptop");
    advance(1000);
    const stopping = recorder.stop();
    recorders[0].onerror?.(new Event("error"));
    expect(await stopping).toBeNull();
    expect(recorder.phase).toBe("error");
    expect(recorder.problem).toBe("failed");
    expect(track.stopped).toBe(true);
  });

  it("keeps the live waveform to what it can show", async () => {
    const { recorder, advance, setLevel } = setup();
    await recorder.start("laptop");
    setLevel(0.25);
    advance(TICK_MS * (LIVE_LEVELS + 30));
    expect(recorder.live).toHaveLength(LIVE_LEVELS);
    expect(recorder.live.at(-1)).toBe(0.25);
  });

  it("ignores a second start while one is under way", async () => {
    const { recorder, recorders } = setup();
    await recorder.start("laptop");
    await recorder.start("phone");
    expect(recorder.peerId).toBe("laptop");
    expect(recorders).toHaveLength(1);
  });
});
