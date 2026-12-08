/**
 * Voice notes, apart from any device: the recording formats, the limits, how
 * a duration reads, the metadata's wire form, and what to tell the user when
 * the microphone cannot be used. Pure.
 */
import type { VoiceMeta } from "$lib/state/model";
import { MAX_WAVEFORM_CHARS } from "./waveform";

/** A recording stops by itself here and waits in the bar to be sent. */
export const MAX_RECORDING_MS = 15 * 60_000;
/** Shorter recordings are a slip of the finger: discarded without a word. */
export const MIN_RECORDING_MS = 500;
/** Longest duration the metadata may state (the protocol's bound). */
export const MAX_VOICE_DURATION_MS = 60 * 60_000;

export interface RecordingFormat {
  /** What MediaRecorder is asked for. */
  mimeType: string;
  /** What the saved file is called; never `webm`, which peers take for video. */
  extension: "m4a" | "weba" | "ogg";
  /** A speech bitrate for the codec. */
  audioBitsPerSecond: number;
}

/**
 * In order of preference: AAC in MP4 plays in every target webview (WebView2,
 * WebKit, Android); Opus in WebM is what Chromium records when it has no MP4.
 */
export const RECORDING_FORMATS: readonly RecordingFormat[] = [
  { mimeType: "audio/mp4;codecs=mp4a.40.2", extension: "m4a", audioBitsPerSecond: 64_000 },
  { mimeType: "audio/mp4", extension: "m4a", audioBitsPerSecond: 64_000 },
  { mimeType: "audio/webm;codecs=opus", extension: "weba", audioBitsPerSecond: 32_000 },
  { mimeType: "audio/ogg;codecs=opus", extension: "ogg", audioBitsPerSecond: 32_000 },
];

/** The first format this webview can record, or null when it can record none. */
export function pickRecordingFormat(
  isTypeSupported: (mimeType: string) => boolean,
): RecordingFormat | null {
  for (const format of RECORDING_FORMATS) {
    try {
      if (isTypeSupported(format.mimeType)) return format;
    } catch {
      // An engine that throws for a type it does not know cannot record it.
    }
  }
  return null;
}

/** `0:42`, `12:05`, `1:02:03`. */
export function formatDuration(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** A duration as a screen reader should say it: "1 minute 5 seconds". */
export function spokenDuration(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  const unit = (count: number, name: string) => `${count} ${name}${count === 1 ? "" : "s"}`;
  if (minutes === 0) return unit(seconds, "second");
  return seconds === 0
    ? unit(minutes, "minute")
    : `${unit(minutes, "minute")} ${unit(seconds, "second")}`;
}

/** How a voice note reads in a conversation list, a reply quote or a notification. */
export function voiceLabel(durationMs?: number): string {
  return durationMs && durationMs >= 1000
    ? `Voice message (${formatDuration(durationMs)})`
    : "Voice message";
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * Voice metadata from anywhere untrusted (saved history, a peer through the
 * backend): a duration within the protocol's bound, and a waveform only if it
 * is base64 of a sane length. Undefined when there is no usable duration.
 */
export function sanitizeVoiceMeta(raw: unknown): VoiceMeta | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { durationMs, waveform } = raw as Record<string, unknown>;
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) {
    return undefined;
  }
  return {
    durationMs: Math.round(Math.min(durationMs, MAX_VOICE_DURATION_MS)),
    waveform:
      typeof waveform === "string" && waveform.length <= MAX_WAVEFORM_CHARS && BASE64.test(waveform)
        ? waveform
        : "",
  };
}

/** The wire and event form: `{ duration_ms, waveform }`. */
export interface WireVoiceMeta {
  duration_ms: number;
  waveform: string;
}

export function voiceMetaFromWire(raw: WireVoiceMeta | null | undefined): VoiceMeta | undefined {
  return raw
    ? sanitizeVoiceMeta({ durationMs: raw.duration_ms, waveform: raw.waveform })
    : undefined;
}

export function voiceMetaToWire(voice: VoiceMeta): WireVoiceMeta {
  return {
    duration_ms: Math.round(Math.min(Math.max(0, voice.durationMs), MAX_VOICE_DURATION_MS)),
    waveform: voice.waveform,
  };
}

/** Why the microphone could not be used. */
export type MicrophoneProblem = "unavailable" | "denied" | "no-device" | "busy" | "failed";

/** The problem behind a getUserMedia or MediaRecorder failure. */
export function microphoneProblem(error: unknown): MicrophoneProblem {
  const name =
    typeof error === "object" && error !== null ? (error as { name?: unknown }).name : "";
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return "denied";
    case "NotFoundError":
    case "DevicesNotFoundError":
    case "OverconstrainedError":
      return "no-device";
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      return "busy";
    default:
      return "failed";
  }
}

export type PlatformName = "windows" | "macos" | "android" | "linux";

/** What to tell the user, and for a refused permission how to allow it. */
export function microphoneHelp(problem: MicrophoneProblem, platform: PlatformName): string {
  switch (problem) {
    case "unavailable":
      return "Voice messages can't be recorded here: this system's web view has no audio recording.";
    case "no-device":
      return "No microphone was found. Connect one and try again.";
    case "busy":
      return platform === "windows"
        ? "The microphone couldn't be started. Another app may be using it, or microphone access may be off in Windows Settings → Privacy & security → Microphone."
        : "The microphone couldn't be started. Another app may be using it.";
    case "failed":
      return "The recording stopped because of an error. Try again.";
    case "denied":
      switch (platform) {
        case "windows":
          return "LanDrop isn't allowed to use the microphone. In Windows Settings → Privacy & security → Microphone, turn on microphone access and “Let desktop apps access your microphone”, then try again.";
        case "macos":
          return "LanDrop isn't allowed to use the microphone. In System Settings → Privacy & Security → Microphone, turn on LanDrop, then try again.";
        case "android":
          return "LanDrop isn't allowed to use the microphone. In Settings → Apps → LanDrop → Permissions, allow Microphone, then try again.";
        case "linux":
          return "LanDrop isn't allowed to use the microphone. Check your desktop's privacy or sound settings allow LanDrop to record, then try again.";
      }
  }
}
