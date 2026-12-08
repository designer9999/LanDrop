<!--
  The composer's bar while a voice note records: delete, the pulsing record
  dot and the time, the live waveform, pause or resume where the recorder
  can, and send. Escape deletes the recording. At the length limit the
  recording stops by itself and waits here to be sent.

  The state and the time are announced politely, every ten seconds while
  recording, so a screen reader is told without being talked over.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import type { VoiceRecorder } from "$lib/audio/recorder.svelte";
  import { formatDuration, spokenDuration } from "$lib/audio/voice";
  import WaveBars from "../message/WaveBars.svelte";

  interface Props {
    recorder: VoiceRecorder;
    onsend: () => void;
    ondiscard: () => void;
  }

  let { recorder, onsend, ondiscard }: Props = $props();

  let sendButton: HTMLElement | undefined = $state();

  const phase = $derived(recorder.phase);
  const recording = $derived(phase === "recording");
  const paused = $derived(phase === "paused");
  const ready = $derived(phase === "ready");
  const busy = $derived(phase === "requesting" || phase === "stopping");
  /** Whole ten seconds, so the announcement changes no more often than that. */
  const spokenAt = $derived(Math.floor(recorder.elapsedMs / 10_000) * 10_000);
  const announcement = $derived.by(() => {
    switch (phase) {
      case "requesting":
        return "Starting the microphone";
      case "recording":
        return spokenAt === 0
          ? "Recording a voice message"
          : `Recording, ${spokenDuration(spokenAt)}`;
      case "paused":
        return `Recording paused at ${spokenDuration(recorder.elapsedMs)}`;
      case "stopping":
        return "Finishing the recording";
      case "ready":
        return recorder.limitReached
          ? `Recording stopped at the ${spokenDuration(recorder.elapsedMs)} limit. Send it or delete it.`
          : "Recording ready to send";
      default:
        return "";
    }
  });

  /**
   * Put the keyboard on send once the bar is there. Its focus ring shows
   * only when the recording was started from the keyboard.
   */
  export function focus(visible: boolean) {
    sendButton?.querySelector("button")?.focus({ focusVisible: visible });
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      ondiscard();
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="recording" role="group" aria-label="Voice message recording" onkeydown={handleKeydown}>
  <IconButton title="Delete recording" disabled={phase === "stopping"} onclick={ondiscard}>
    <Icon name="delete" />
  </IconButton>

  <span class="status">
    <span class="dot" class:dot-live={recording} class:dot-held={paused || ready} aria-hidden="true"
    ></span>
    <span class="time type-title-medium" role="timer" aria-label="Recorded time">
      {formatDuration(recorder.elapsedMs)}
    </span>
  </span>

  <span class="wave" class:wave-held={!recording}>
    {#if ready && recorder.limitReached}
      <span class="note type-body-medium">Limit reached</span>
    {:else if phase === "requesting"}
      <span class="note type-body-medium">Starting the microphone…</span>
    {:else}
      <WaveBars levels={recorder.live} mode="recent" />
    {/if}
  </span>

  {#if recorder.canPause && (recording || paused)}
    <IconButton
      title={paused ? "Resume recording" : "Pause recording"}
      onclick={() => (paused ? recorder.resume() : recorder.pause())}
    >
      <Icon name={paused ? "mic" : "pause"} />
    </IconButton>
  {/if}

  <span class="send" bind:this={sendButton}>
    <IconButton variant="filled" title="Send voice message" disabled={busy} onclick={onsend}>
      <Icon name="send" filled />
    </IconButton>
  </span>

  <span class="sr-only" aria-live="polite">{announcement}</span>
</div>

<style>
  .recording {
    flex: 1;
    display: flex;
    align-items: center;
    gap: var(--md-sys-measurement-space50);
    min-inline-size: 0;
    min-block-size: var(--md-comp-icon-button-small-container-height);
  }
  .status {
    display: inline-flex;
    align-items: center;
    gap: var(--md-sys-measurement-space100);
    padding-inline: var(--md-sys-measurement-space50);
  }
  .dot {
    flex: none;
    inline-size: var(--app-record-indicator-size);
    block-size: var(--app-record-indicator-size);
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--md-sys-color-error);
  }
  /* A slow breath, not a blink; an opacity change only, so it stays with
     reduced motion as the progress indicators' pulse does. */
  .dot-live {
    animation: record-pulse var(--app-motion-record-pulse) infinite alternate;
  }
  .dot-held {
    background-color: var(--md-sys-color-on-surface-variant);
  }
  @keyframes record-pulse {
    to {
      opacity: var(--app-pulse-opacity);
    }
  }
  .time {
    min-inline-size: 4ch;
    font-variant-numeric: tabular-nums;
    color: var(--md-sys-color-on-surface);
  }
  .wave {
    flex: 1;
    display: flex;
    align-items: center;
    min-inline-size: 0;
    block-size: var(--app-voice-live-height);
    padding-inline: var(--md-sys-measurement-space100);
    color: var(--md-sys-color-on-surface-variant);
    --wave-active: var(--md-sys-color-primary);
  }
  .wave-held {
    --wave-active: var(--md-sys-color-on-surface-variant);
  }
  .note {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .send {
    display: inline-flex;
  }
</style>
