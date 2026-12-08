/**
 * Notification sounds using Web Audio API.
 * No external files needed — generates clean tones programmatically.
 */

let audioCtx: AudioContext | null = null;

/** A chime that could not start within this time is dropped, not played late. */
const MAX_START_DELAY_MS = 2000;

function getCtx(): AudioContext | null {
  try {
    audioCtx ??= new AudioContext();
  } catch {
    // No audio output, or Web Audio unavailable: stay silent.
    return null;
  }
  return audioCtx;
}

/** Short two-tone chime — file/message received */
export function playReceiveSound() {
  const ctx = getCtx();
  if (!ctx) return;
  if (ctx.state === "running") {
    chime(ctx);
    return;
  }
  // The webview suspends a context that is idle or in the background, and one
  // created before the first click starts out suspended. resume() may not
  // settle until the user next touches the window, so a chime that had to
  // wait is dropped instead of sounding long after its message.
  const askedAt = Date.now();
  ctx
    .resume()
    .then(() => {
      if (Date.now() - askedAt <= MAX_START_DELAY_MS) chime(ctx);
    })
    .catch(() => {});
}

function chime(ctx: AudioContext) {
  const now = ctx.currentTime;

  // Two ascending notes: E5 → G5
  playTone(ctx, 659.25, now, 0.12, 0.15);
  playTone(ctx, 783.99, now + 0.12, 0.15, 0.18);
}

function playTone(
  ctx: AudioContext,
  freq: number,
  start: number,
  duration: number,
  volume: number,
) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = "sine";
  osc.frequency.value = freq;
  osc.connect(gain);
  gain.connect(ctx.destination);

  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(volume, start + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.001, start + duration);

  osc.start(start);
  osc.stop(start + duration + 0.01);
}
