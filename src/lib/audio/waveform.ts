/**
 * A voice note's waveform: the loudness measured while recording, reduced to
 * a few one-byte bars that travel with the note as base64, and laid out again
 * for whatever width draws them. Pure: no audio, no DOM.
 */

/** Bars a recorded waveform has: one byte each, 64 base64 characters. */
export const WAVEFORM_BARS = 48;
/** Longest waveform accepted from a peer, in base64 characters (the backend's bound). */
export const MAX_WAVEFORM_CHARS = 128;

/** Quieter than this, in dB below full scale, draws as silence. */
const FLOOR_DB = -50;

/**
 * Loudness of a root-mean-square amplitude (0 to 1) on a 0-to-1 scale that
 * follows hearing rather than amplitude: −50 dB and below is 0, full scale 1.
 */
export function levelFromRms(rms: number): number {
  if (!(rms > 0)) return 0;
  const db = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, (db - FLOOR_DB) / -FLOOR_DB));
}

/**
 * Loudness of one block of time-domain samples as an AnalyserNode reports
 * them in bytes (silence is 128).
 */
export function levelFromSamples(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const amplitude = (samples[index] - 128) / 128;
    sum += amplitude * amplitude;
  }
  return levelFromRms(Math.sqrt(sum / samples.length));
}

/**
 * The levels sampled while recording, as `bars` bytes: each bar is the mean
 * of its share of the recording (a calm outline, not every peak), scaled so
 * that the loudest bar is full height. A recording shorter than `bars`
 * samples is stretched. Nothing recorded gives silence.
 */
export function reduceLevels(levels: readonly number[], bars = WAVEFORM_BARS): Uint8Array {
  const out = new Uint8Array(bars);
  if (levels.length === 0 || bars <= 0) return out;
  const means: number[] = [];
  for (let bar = 0; bar < bars; bar += 1) {
    const start = Math.floor((bar * levels.length) / bars);
    const end = Math.max(start + 1, Math.floor(((bar + 1) * levels.length) / bars));
    let sum = 0;
    for (let index = start; index < end; index += 1) sum += clamp01(levels[index]);
    means.push(sum / (end - start));
  }
  const loudest = Math.max(...means);
  if (loudest <= 0) return out;
  means.forEach((mean, bar) => (out[bar] = Math.round((mean / loudest) * 255)));
  return out;
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export function encodeWaveform(bars: Uint8Array): string {
  return btoa(String.fromCharCode(...bars));
}

/**
 * Bar heights from 0 to 1, or null when there is no usable waveform: empty,
 * too long, or not base64. A peer wrote it, so nothing is trusted.
 */
export function decodeWaveform(text: string | null | undefined): number[] | null {
  if (!text || text.length > MAX_WAVEFORM_CHARS || !BASE64.test(text)) return null;
  let binary: string;
  try {
    binary = atob(text);
  } catch {
    return null;
  }
  if (binary.length === 0) return null;
  return Array.from(binary, (char) => char.charCodeAt(0) / 255);
}

/**
 * `values` drawn as `count` bars: shrinking keeps the loudest of each span,
 * so short sounds do not vanish; stretching repeats bars.
 */
export function resampleBars(values: readonly number[], count: number): number[] {
  if (count <= 0 || values.length === 0) return [];
  if (values.length === count) return [...values];
  const out: number[] = [];
  for (let bar = 0; bar < count; bar += 1) {
    const start = Math.floor((bar * values.length) / count);
    const end = Math.max(start + 1, Math.floor(((bar + 1) * values.length) / count));
    let loudest = 0;
    for (let index = start; index < end; index += 1) loudest = Math.max(loudest, values[index]);
    out.push(loudest);
  }
  return out;
}

/** The newest `count` levels, oldest first, with silence before them while there are fewer. */
export function recentLevels(levels: readonly number[], count: number): number[] {
  if (count <= 0) return [];
  const recent = levels.slice(-count);
  return [...new Array<number>(count - recent.length).fill(0), ...recent];
}

/** How many bars of `barWidth` with `gap` between them fit in `width`. */
export function barsThatFit(width: number, barWidth: number, gap: number): number {
  if (!(width > 0) || !(barWidth > 0)) return 0;
  return Math.max(0, Math.floor((width + gap) / (barWidth + gap)));
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}
