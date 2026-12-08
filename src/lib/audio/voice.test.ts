import { describe, expect, it } from "vitest";
import {
  MAX_VOICE_DURATION_MS,
  formatDuration,
  microphoneHelp,
  microphoneProblem,
  pickRecordingFormat,
  sanitizeVoiceMeta,
  spokenDuration,
  voiceLabel,
  voiceMetaFromWire,
  voiceMetaToWire,
} from "./voice";

describe("pickRecordingFormat", () => {
  const supports =
    (...types: string[]) =>
    (type: string) =>
      types.includes(type);

  it("prefers AAC in MP4, then Opus in WebM, then Opus in Ogg", () => {
    expect(
      pickRecordingFormat(supports("audio/mp4;codecs=mp4a.40.2", "audio/webm;codecs=opus")),
    ).toMatchObject({ mimeType: "audio/mp4;codecs=mp4a.40.2", extension: "m4a" });
    expect(pickRecordingFormat(supports("audio/mp4"))).toMatchObject({ extension: "m4a" });
    expect(pickRecordingFormat(supports("audio/webm;codecs=opus"))).toMatchObject({
      extension: "weba",
      audioBitsPerSecond: 32_000,
    });
    expect(pickRecordingFormat(supports("audio/ogg;codecs=opus"))).toMatchObject({
      extension: "ogg",
    });
  });

  it("never records WebM video or saves as .webm, and reports when nothing records", () => {
    expect(pickRecordingFormat(supports("video/webm", "audio/webm"))).toBeNull();
    expect(
      pickRecordingFormat(() => {
        throw new Error("unknown type");
      }),
    ).toBeNull();
  });
});

describe("durations", () => {
  it("reads like a clock", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(999)).toBe("0:00");
    expect(formatDuration(42_500)).toBe("0:42");
    expect(formatDuration(15 * 60_000)).toBe("15:00");
    expect(formatDuration(3_723_000)).toBe("1:02:03");
    expect(formatDuration(-5)).toBe("0:00");
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe("0:00");
  });

  it("is spoken in words", () => {
    expect(spokenDuration(1000)).toBe("1 second");
    expect(spokenDuration(42_000)).toBe("42 seconds");
    expect(spokenDuration(60_000)).toBe("1 minute");
    expect(spokenDuration(125_000)).toBe("2 minutes 5 seconds");
  });

  it("labels a voice note with its length", () => {
    expect(voiceLabel(42_000)).toBe("Voice message (0:42)");
    expect(voiceLabel(0)).toBe("Voice message");
    expect(voiceLabel(undefined)).toBe("Voice message");
  });
});

describe("voice metadata", () => {
  it("keeps sane values and repairs the rest", () => {
    expect(sanitizeVoiceMeta({ durationMs: 4200, waveform: "gIA=" })).toEqual({
      durationMs: 4200,
      waveform: "gIA=",
    });
    expect(sanitizeVoiceMeta({ durationMs: 1e12, waveform: "<b>" })).toEqual({
      durationMs: MAX_VOICE_DURATION_MS,
      waveform: "",
    });
    expect(sanitizeVoiceMeta({ durationMs: 10.6, waveform: "A".repeat(200) })).toEqual({
      durationMs: 11,
      waveform: "",
    });
    for (const raw of [null, "x", {}, { durationMs: -1 }, { durationMs: Number.NaN }]) {
      expect(sanitizeVoiceMeta(raw)).toBeUndefined();
    }
  });

  it("converts to and from the wire's snake_case form", () => {
    expect(voiceMetaFromWire({ duration_ms: 1500, waveform: "gIA=" })).toEqual({
      durationMs: 1500,
      waveform: "gIA=",
    });
    expect(voiceMetaFromWire(null)).toBeUndefined();
    expect(voiceMetaToWire({ durationMs: 1500.4, waveform: "gIA=" })).toEqual({
      duration_ms: 1500,
      waveform: "gIA=",
    });
  });
});

describe("microphone problems", () => {
  const named = (name: string) => Object.assign(new Error(name), { name });

  it("tells a refusal from a missing or busy device", () => {
    expect(microphoneProblem(named("NotAllowedError"))).toBe("denied");
    expect(microphoneProblem(named("SecurityError"))).toBe("denied");
    expect(microphoneProblem(named("NotFoundError"))).toBe("no-device");
    expect(microphoneProblem(named("NotReadableError"))).toBe("busy");
    expect(microphoneProblem(named("TypeError"))).toBe("failed");
    expect(microphoneProblem("nonsense")).toBe("failed");
  });

  it("says how to allow the microphone on each platform", () => {
    expect(microphoneHelp("denied", "windows")).toContain("Privacy & security → Microphone");
    expect(microphoneHelp("denied", "macos")).toContain("System Settings");
    expect(microphoneHelp("denied", "android")).toContain("Permissions");
    expect(microphoneHelp("denied", "linux")).toContain("allow LanDrop");
    expect(microphoneHelp("unavailable", "linux")).toContain("can't be recorded");
  });
});
