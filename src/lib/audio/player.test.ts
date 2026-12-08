import { describe, expect, it, vi } from "vitest";
import { VoicePlayer, type AudioElementLike, type PlayerSource } from "./player.svelte";

class FakeAudio implements AudioElementLike {
  src = "";
  currentTime = 0;
  duration = Number.NaN;
  playbackRate = 1;
  preload = "";
  paused = true;
  refuse = false;
  readonly listeners = new Map<string, Array<() => void>>();

  async play() {
    if (this.refuse) throw new Error("NotAllowedError");
    this.paused = false;
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.emit("pause");
  }
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }
  load() {}
  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string) {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
}

function setup() {
  const audio = new FakeAudio();
  let frame: (() => void) | null = null;
  const probes: FakeAudio[] = [];
  const timers: Array<() => void> = [];
  let created = 0;
  const player = new VoicePlayer({
    // The first element plays; any later one only reads a length.
    createElement: () => {
      created += 1;
      if (created === 1) return audio;
      const probe = new FakeAudio();
      probes.push(probe);
      return probe;
    },
    everyFrame: (callback) => {
      frame = callback;
      return () => (frame = null);
    },
    after: (_ms, then) => void timers.push(then),
  });
  const released: string[] = [];
  const source = (url: string) => async (): Promise<PlayerSource> => ({
    url,
    release: () => released.push(url),
  });
  return {
    player,
    audio,
    probes,
    timers,
    released,
    source,
    /** The element moved on to `seconds`; the next frame reads it. */
    playTo(seconds: number) {
      audio.currentTime = seconds;
      frame?.();
    },
    following: () => frame !== null,
  };
}

describe("VoicePlayer", () => {
  it("plays a note, follows its position and pauses it", async () => {
    const { player, audio, source, playTo, following } = setup();
    await player.toggle("m1", source("asset://a.m4a"));
    expect(audio.src).toBe("asset://a.m4a");
    expect(player.isPlaying("m1")).toBe(true);
    playTo(1.5);
    expect(player.positionOf("m1")).toBe(1500);
    await player.toggle("m1", source("asset://a.m4a"));
    expect(player.isPlaying("m1")).toBe(false);
    expect(following()).toBe(false);
    expect(player.positionOf("m1")).toBe(1500);
  });

  it("plays one note at a time and remembers where the other was left", async () => {
    const { player, audio, released, source, playTo } = setup();
    await player.play("m1", source("asset://a.m4a"));
    playTo(4);
    await player.play("m2", source("asset://b.m4a"));
    expect(player.isPlaying("m1")).toBe(false);
    expect(player.isPlaying("m2")).toBe(true);
    expect(audio.src).toBe("asset://b.m4a");
    expect(released).toEqual(["asset://a.m4a"]);
    expect(player.positionOf("m1")).toBe(4000);

    // Back to the first: it resumes where it was.
    await player.play("m1", source("asset://a.m4a"));
    expect(audio.currentTime).toBe(4);
  });

  it("seeks the playing note at once and another for when it plays", async () => {
    const { player, audio, source } = setup();
    await player.play("m1", source("asset://a.m4a"));
    player.seek("m1", 2500);
    expect(audio.currentTime).toBe(2.5);
    expect(player.positionOf("m1")).toBe(2500);
    player.seek("m2", 7000);
    expect(player.positionOf("m2")).toBe(7000);
    await player.play("m2", source("asset://b.m4a"));
    expect(audio.currentTime).toBe(7);
    player.seek("m2", -5);
    expect(audio.currentTime).toBe(0);
  });

  it("cycles the speed for every note", async () => {
    const { player, audio, source } = setup();
    expect(player.rate).toBe(1);
    player.cycleRate();
    expect(player.rate).toBe(1.5);
    await player.play("m1", source("asset://a.m4a"));
    expect(audio.playbackRate).toBe(1.5);
    player.cycleRate();
    expect(audio.playbackRate).toBe(2);
    player.cycleRate();
    expect(player.rate).toBe(1);
  });

  it("goes back to the start when a note ends", async () => {
    const { player, audio, source, playTo } = setup();
    await player.play("m1", source("asset://a.m4a"));
    playTo(9);
    audio.paused = true;
    audio.emit("ended");
    expect(player.isPlaying("m1")).toBe(false);
    expect(player.positionOf("m1")).toBe(0);
    expect(audio.currentTime).toBe(0);
  });

  it("learns a plain audio file's length from the element", async () => {
    const { player, audio, source } = setup();
    await player.play("song", source("asset://song.mp3"));
    audio.duration = 183.4;
    audio.emit("loadedmetadata");
    expect(player.durationOf("song")).toBe(183_400);
    expect(player.durationOf("other")).toBe(0);
  });

  it("reads an audio file's length without playing it, once", async () => {
    const { player, audio, probes, released, source } = setup();
    await player.play("other", source("asset://x.m4a"));
    const probing = player.probe("song", source("asset://song.mp3"));
    await vi.waitFor(() => expect(probes).toHaveLength(1));
    expect(probes[0].src).toBe("asset://song.mp3");
    expect(probes[0].preload).toBe("metadata");
    probes[0].duration = 61.5;
    probes[0].emit("loadedmetadata");
    await probing;
    expect(player.durationOf("song")).toBe(61_500);
    expect(released).toContain("asset://song.mp3");
    // The playing note is untouched, and a second probe reads nothing.
    expect(audio.src).toBe("asset://x.m4a");
    await player.probe("song", source("asset://song.mp3"));
    expect(probes).toHaveLength(1);
  });

  it("gives up on a length that never comes", async () => {
    const { player, probes, timers, source } = setup();
    await player.play("other", source("asset://x.m4a"));
    const probing = player.probe("stream", source("asset://stream.mp3"));
    await vi.waitFor(() => expect(timers).toHaveLength(1));
    timers[0]();
    await probing;
    expect(player.durationOf("stream")).toBe(0);
    expect(probes[0].src).toBe("");
  });

  it("reports a note it cannot play instead of looking stuck", async () => {
    const { player, audio, source } = setup();
    await player.play("missing", async () => null);
    expect(player.failed).toBe(true);
    expect(player.playing).toBe(false);
    audio.refuse = true;
    await player.play("m1", source("asset://a.m4a"));
    expect(player.failed).toBe(true);
    expect(player.isPlaying("m1")).toBe(false);
  });

  it("ignores a source that arrives after another note was chosen", async () => {
    const { player, audio, released, source } = setup();
    let answer!: (value: PlayerSource) => void;
    const slow = player.play(
      "m1",
      () => new Promise<PlayerSource>((resolve) => (answer = resolve)),
    );
    await player.play("m2", source("asset://b.m4a"));
    answer({ url: "asset://a.m4a", release: () => released.push("late") });
    await slow;
    expect(audio.src).toBe("asset://b.m4a");
    expect(player.isPlaying("m2")).toBe(true);
    expect(released).toContain("late");
  });

  it("stops when something else pauses the element", async () => {
    const { player, audio, source } = setup();
    await player.play("m1", source("asset://a.m4a"));
    audio.pause();
    expect(player.playing).toBe(false);
  });

  it("forgets a note that is gone", async () => {
    const { player, released, source } = setup();
    player.seek("m2", 3000);
    player.forget("m2");
    expect(player.positionOf("m2")).toBe(0);
    await player.play("m1", source("asset://a.m4a"));
    player.forget("m1");
    expect(player.current).toBeNull();
    expect(released).toEqual(["asset://a.m4a"]);
  });
});
