import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The slice of Web Audio the chime uses, with a controllable suspended state. */
class FakeAudioContext {
  static last: FakeAudioContext;
  state: AudioContextState = "running";
  currentTime = 0;
  destination = {};
  started = 0;
  resumeCalls = 0;
  pendingResume: (() => void) | null = null;

  constructor() {
    FakeAudioContext.last = this;
  }
  resume() {
    this.resumeCalls += 1;
    return new Promise<void>((resolve) => {
      this.pendingResume = () => {
        this.state = "running";
        resolve();
      };
    });
  }
  createOscillator() {
    return {
      type: "",
      frequency: { value: 0 },
      connect: () => {},
      start: () => {
        this.started += 1;
      },
      stop: () => {},
    };
  }
  createGain() {
    const ramp = () => {};
    return {
      connect: () => {},
      gain: {
        setValueAtTime: ramp,
        linearRampToValueAtTime: ramp,
        exponentialRampToValueAtTime: ramp,
      },
    };
  }
}

async function loadModule() {
  vi.resetModules();
  return import("./notification-sound");
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("AudioContext", FakeAudioContext);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("playReceiveSound", () => {
  it("plays both notes at once on a running context", async () => {
    const { playReceiveSound } = await loadModule();
    playReceiveSound();
    expect(FakeAudioContext.last.started).toBe(2);
    expect(FakeAudioContext.last.resumeCalls).toBe(0);
  });

  it("resumes a suspended context before playing", async () => {
    const { playReceiveSound } = await loadModule();
    playReceiveSound();
    const context = FakeAudioContext.last;
    context.started = 0;
    context.state = "suspended";

    playReceiveSound();
    expect(context.resumeCalls).toBe(1);
    expect(context.started).toBe(0);

    context.pendingResume?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(context.started).toBe(2);
  });

  it("drops a chime the browser only lets through long after the message", async () => {
    const { playReceiveSound } = await loadModule();
    playReceiveSound();
    const context = FakeAudioContext.last;
    context.started = 0;
    context.state = "suspended";

    // Two messages arrive while audio is blocked; the user clicks a minute later.
    playReceiveSound();
    playReceiveSound();
    const resumeFirst = context.pendingResume;
    await vi.advanceTimersByTimeAsync(60_000);
    resumeFirst?.();
    context.pendingResume?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(context.started).toBe(0);
  });

  it("does not throw where Web Audio is unavailable", async () => {
    vi.stubGlobal(
      "AudioContext",
      class {
        constructor() {
          throw new Error("no audio device");
        }
      },
    );
    const { playReceiveSound } = await loadModule();
    expect(() => playReceiveSound()).not.toThrow();
  });
});
