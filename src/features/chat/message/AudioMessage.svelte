<!--
  A voice note, or any audio attachment, played inline: play and pause, a
  waveform that fills as it plays and seeks where it is pressed or dragged (a
  plain track when the note carries no waveform), the time, and while the
  note is loaded its speed. For assistive technology the waveform is a
  slider: arrow keys move five seconds, Page keys a tenth, Home and End to
  either end.

  Playback belongs to the app's one player (src/lib/audio/player.svelte.ts),
  so a note keeps playing, and keeps its place, while its bubble scrolls out
  of view and is rebuilt. `key` names the note to the player.

  `compact` is the one-row form of the composer's tray. `trailing` is drawn
  at the end of the time row: the bubble puts its time and delivery mark
  there when nothing follows the note.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import { getVoicePlayer } from "$lib/audio/player.svelte";
  import { formatDuration } from "$lib/audio/voice";
  import { decodeWaveform } from "$lib/audio/waveform";
  import { isContentUri } from "$lib/platform/android";
  import { getMediaUrl, releaseMediaUrl } from "$lib/platform/media";
  import type { MessageAttachment } from "$lib/state/model";
  import WaveBars from "./WaveBars.svelte";

  interface Props {
    attachment: MessageAttachment;
    key: string;
    compact?: boolean;
    trailing?: Snippet;
  }

  let { attachment, key, compact = false, trailing }: Props = $props();

  const SEEK_STEP_MS = 5000;

  const player = getVoicePlayer();
  const levels = $derived(decodeWaveform(attachment.voice?.waveform));
  const isVoice = $derived(attachment.voice !== undefined);
  const total = $derived(attachment.voice?.durationMs || player.durationOf(key));
  const loaded = $derived(player.current === key);
  const playing = $derived(player.isPlaying(key));
  const failed = $derived(loaded && player.failed);
  const position = $derived(Math.min(player.positionOf(key), total || Infinity));
  const progress = $derived(total > 0 ? position / total : 0);
  const started = $derived(playing || position > 0);
  const time = $derived(
    started ? formatDuration(position) : total > 0 ? formatDuration(total) : "",
  );
  const what = $derived(isVoice ? "voice message" : attachment.name);

  let track: HTMLElement | undefined = $state();
  let dragging = false;

  async function source() {
    const url = await getMediaUrl(attachment.path, { name: attachment.name, kind: "audio" });
    return url ? { url, release: () => releaseMediaUrl(url) } : null;
  }

  // An audio file without voice metadata: its length comes from the media. An
  // Android content URI would have to be read whole for that, so it waits
  // until the note is played.
  $effect(() => {
    if (!attachment.voice && !isContentUri(attachment.path)) void player.probe(key, source);
  });

  function toggle() {
    void player.toggle(key, source);
  }

  function seekTo(ms: number) {
    if (total <= 0) return;
    player.seek(key, Math.min(total, Math.max(0, ms)));
  }

  function seekToPointer(clientX: number) {
    const rect = track?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const rtl = getComputedStyle(track!).direction === "rtl";
    const share = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    seekTo((rtl ? 1 - share : share) * total);
  }

  function handlePointerDown(event: PointerEvent) {
    // Scrubbing is not a long-press on the bubble.
    event.stopPropagation();
    if (total <= 0 || event.button !== 0) return;
    dragging = true;
    track?.setPointerCapture(event.pointerId);
    seekToPointer(event.clientX);
  }

  function handlePointerMove(event: PointerEvent) {
    if (dragging) seekToPointer(event.clientX);
  }

  function handlePointerEnd() {
    dragging = false;
  }

  function handleKeydown(event: KeyboardEvent) {
    const page = Math.max(SEEK_STEP_MS, total / 10);
    const moves: Record<string, number> = {
      ArrowRight: position + SEEK_STEP_MS,
      ArrowUp: position + SEEK_STEP_MS,
      ArrowLeft: position - SEEK_STEP_MS,
      ArrowDown: position - SEEK_STEP_MS,
      PageUp: position + page,
      PageDown: position - page,
      Home: 0,
      End: total,
    };
    if (!(event.key in moves) || total <= 0) return;
    event.preventDefault();
    seekTo(moves[event.key]);
  }
</script>

<div class="audio" class:audio-compact={compact}>
  <span class="play">
    <IconButton
      variant="filled"
      title={playing ? "Pause" : "Play"}
      aria-label="{playing ? 'Pause' : 'Play'} {what}"
      onclick={toggle}
    >
      <Icon name={failed ? "error" : playing ? "pause" : "play_arrow"} filled />
    </IconButton>
  </span>

  <div
    bind:this={track}
    class="track touch-target"
    class:track-plain={!levels}
    role="slider"
    tabindex="0"
    aria-label="Position in {what}"
    aria-valuemin={0}
    aria-valuemax={Math.round(total / 1000)}
    aria-valuenow={Math.round(position / 1000)}
    aria-valuetext="{formatDuration(position)} of {total > 0 ? formatDuration(total) : 'unknown'}"
    aria-disabled={total <= 0}
    onpointerdown={handlePointerDown}
    onpointermove={handlePointerMove}
    onpointerup={handlePointerEnd}
    onpointercancel={handlePointerEnd}
    onkeydown={handleKeydown}
  >
    {#if levels}
      <WaveBars {levels} {progress} />
    {:else}
      <span class="line">
        <span class="line-fill" style:inline-size="{progress * 100}%"></span>
        <span class="line-thumb" style:inset-inline-start="{progress * 100}%"></span>
      </span>
    {/if}
  </div>

  <div class="info type-label-medium">
    {#if failed}
      <span class="time">Can't play</span>
    {:else}
      <span class="time" class:time-started={started}>{time}</span>
    {/if}
    {#if loaded && !compact}
      <button
        type="button"
        class="rate state-layer touch-target type-label-medium"
        aria-label="Playback speed {player.rate}×"
        onclick={() => player.cycleRate()}
      >
        {player.rate}×
      </button>
    {/if}
    {#if trailing}
      <span class="trailing">{@render trailing()}</span>
    {/if}
  </div>
</div>

<style>
  .audio {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    grid-template-areas:
      "play track"
      ". info";
    align-items: center;
    column-gap: var(--md-sys-measurement-space100);
    inline-size: var(--app-voice-player-width);
    max-inline-size: 100%;
  }
  .audio-compact {
    grid-template-columns: auto minmax(0, 1fr) auto;
    grid-template-areas: "play track info";
    inline-size: 100%;
  }
  .play {
    grid-area: play;
    display: inline-flex;
  }
  /* The bubble's accent pair; outside a bubble, the filled button's own. */
  .play :global(.icon-btn-filled) {
    --_container: var(--bubble-accent, var(--md-sys-color-primary));
    --_icon: var(--bubble-on-accent, var(--md-sys-color-on-primary));
  }

  .track {
    grid-area: track;
    position: relative;
    display: flex;
    align-items: center;
    block-size: var(--app-voice-waveform-height);
    border-radius: var(--md-sys-shape-corner-extra-small);
    cursor: pointer;
    touch-action: pan-y;
    user-select: none;
    -webkit-user-select: none;
  }
  .track[aria-disabled="true"] {
    cursor: default;
  }

  /* No waveform: a progress track with a thumb. */
  .line {
    position: relative;
    inline-size: 100%;
    block-size: var(--md-comp-progress-indicator-linear-height);
    border-radius: var(--md-sys-shape-corner-full);
    background-color: color-mix(
      in srgb,
      currentColor calc(var(--app-track-tint-opacity) * 100%),
      transparent
    );
  }
  .line-fill {
    position: absolute;
    inset-block: 0;
    inset-inline-start: 0;
    border-radius: inherit;
    background-color: var(--bubble-accent, var(--md-sys-color-primary));
  }
  .line-thumb {
    position: absolute;
    inset-block-start: 50%;
    inline-size: var(--app-record-indicator-size);
    block-size: var(--app-record-indicator-size);
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--bubble-accent, var(--md-sys-color-primary));
    translate: -50% -50%;
  }
  :global([dir="rtl"]) .line-thumb {
    translate: 50% -50%;
  }

  .info {
    grid-area: info;
    display: flex;
    align-items: center;
    gap: var(--md-sys-measurement-space100);
    min-inline-size: 0;
    color: var(--bubble-meta, var(--md-sys-color-on-surface-variant));
  }
  .time {
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .time-started {
    color: var(--bubble-accent, var(--md-sys-color-primary));
  }
  .rate {
    display: inline-flex;
    align-items: center;
    padding: 0 var(--md-sys-measurement-space100);
    block-size: var(--md-sys-measurement-space250);
    border: 0;
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--bubble-accent, var(--md-sys-color-primary));
    color: var(--bubble-on-accent, var(--md-sys-color-on-primary));
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }
  .trailing {
    display: inline-flex;
    margin-inline-start: auto;
  }
  .audio-compact .info {
    padding-inline-end: var(--md-sys-measurement-space50);
  }
</style>
