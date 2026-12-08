import { describe, expect, it } from "vitest";
import {
  MAX_WAVEFORM_CHARS,
  WAVEFORM_BARS,
  barsThatFit,
  decodeWaveform,
  encodeWaveform,
  levelFromRms,
  levelFromSamples,
  recentLevels,
  reduceLevels,
  resampleBars,
} from "./waveform";

describe("loudness", () => {
  it("maps amplitude to a hearing-like 0–1 scale", () => {
    expect(levelFromRms(0)).toBe(0);
    expect(levelFromRms(Number.NaN)).toBe(0);
    expect(levelFromRms(1)).toBe(1);
    expect(levelFromRms(2)).toBe(1);
    // −50 dB is the floor, −25 dB half way.
    expect(levelFromRms(10 ** (-50 / 20))).toBeCloseTo(0);
    expect(levelFromRms(10 ** (-25 / 20))).toBeCloseTo(0.5);
    expect(levelFromRms(10 ** (-80 / 20))).toBe(0);
  });

  it("measures analyser bytes around their silent midpoint", () => {
    expect(levelFromSamples([])).toBe(0);
    expect(levelFromSamples(new Uint8Array(512).fill(128))).toBe(0);
    const square = Uint8Array.from({ length: 512 }, (_, index) => (index % 2 ? 0 : 255));
    expect(levelFromSamples(square)).toBeGreaterThan(0.99);
    const quiet = Uint8Array.from({ length: 512 }, (_, index) => (index % 2 ? 124 : 132));
    expect(levelFromSamples(quiet)).toBeGreaterThan(0);
    expect(levelFromSamples(quiet)).toBeLessThan(levelFromSamples(square));
  });
});

describe("reduceLevels", () => {
  it("makes the agreed number of one-byte bars, loudest at full height", () => {
    const levels = Array.from({ length: 480 }, (_, index) => (index < 240 ? 0.2 : 0.8));
    const bars = reduceLevels(levels);
    expect(bars).toHaveLength(WAVEFORM_BARS);
    expect(Math.max(...bars)).toBe(255);
    expect(bars[0]).toBe(Math.round((0.2 / 0.8) * 255));
    expect(bars[47]).toBe(255);
  });

  it("averages each share, so one spike does not fill a bar", () => {
    const levels = new Array<number>(96).fill(0.1);
    levels[1] = 1;
    const bars = reduceLevels(levels);
    // Bar 0 holds samples 0 and 1: (0.1 + 1) / 2 = 0.55, the loudest bar.
    expect(bars[0]).toBe(255);
    expect(bars[1]).toBe(Math.round((0.1 / 0.55) * 255));
  });

  it("stretches a short recording and draws silence as silence", () => {
    expect([...reduceLevels([0.5, 1], 4)]).toEqual([128, 128, 255, 255]);
    expect([...reduceLevels([], 4)]).toEqual([0, 0, 0, 0]);
    expect([...reduceLevels([0, 0, 0], 3)]).toEqual([0, 0, 0]);
    expect([...reduceLevels([Number.NaN, 2, -1], 3)]).toEqual([0, 255, 0]);
  });
});

describe("waveform encoding", () => {
  it("round-trips as base64 within the wire bound", () => {
    const bars = reduceLevels(Array.from({ length: 200 }, (_, index) => (index % 7) / 7));
    const text = encodeWaveform(bars);
    expect(text.length).toBeLessThanOrEqual(MAX_WAVEFORM_CHARS);
    expect(text).toHaveLength(64);
    expect(decodeWaveform(text)?.map((value) => Math.round(value * 255))).toEqual([...bars]);
  });

  it("refuses what a peer could send instead of a waveform", () => {
    expect(decodeWaveform(undefined)).toBeNull();
    expect(decodeWaveform("")).toBeNull();
    expect(decodeWaveform("not base64!")).toBeNull();
    expect(decodeWaveform("A".repeat(MAX_WAVEFORM_CHARS + 4))).toBeNull();
    expect(decodeWaveform("A")).toBeNull();
    expect(decodeWaveform("/w==")).toEqual([1]);
  });
});

describe("bar layout", () => {
  it("keeps the loudest of each span when shrinking and repeats when stretching", () => {
    expect(resampleBars([0.1, 0.9, 0.2, 0.3], 2)).toEqual([0.9, 0.3]);
    expect(resampleBars([0.1, 0.9], 4)).toEqual([0.1, 0.1, 0.9, 0.9]);
    expect(resampleBars([0.4], 1)).toEqual([0.4]);
    expect(resampleBars([], 3)).toEqual([]);
    expect(resampleBars([1], 0)).toEqual([]);
  });

  it("shows the newest levels, with silence before them", () => {
    expect(recentLevels([0.1, 0.2, 0.3], 2)).toEqual([0.2, 0.3]);
    expect(recentLevels([0.5], 3)).toEqual([0, 0, 0.5]);
    expect(recentLevels([0.5], 0)).toEqual([]);
  });

  it("counts the bars that fit a width", () => {
    // 3 px bars with 2 px gaps: 10 bars take 48 px.
    expect(barsThatFit(48, 3, 2)).toBe(10);
    expect(barsThatFit(47, 3, 2)).toBe(9);
    expect(barsThatFit(0, 3, 2)).toBe(0);
    expect(barsThatFit(Number.NaN, 3, 2)).toBe(0);
  });
});
