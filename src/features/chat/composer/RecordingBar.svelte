<!--
  The composer's bar while a voice note records: delete, the pulsing record
  dot and the time, the live waveform, pause or resume where the recorder
  can, and send. Escape keeps the recording for review. At the length limit the
  recording stops by itself and waits here to be sent.

  The state and the time are announced politely, every ten seconds while
  recording, so a screen reader is told without being talked over.
-->
<script lang="ts">
  import Dialog from "$lib/ui/Dialog.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import type { VoiceRecorder } from "$lib/audio/recorder.svelte";
  import { formatDuration, spokenDuration } from "$lib/audio/voice";
  import WaveBars from "../message/WaveBars.svelte";

  interface Props {
    recorder: VoiceRecorder;
    onsend: () => void;
    onreview: () => void;
    ondiscard: () => void;
  }

  let { recorder, onsend, ondiscard, onreview }: Props = $props();

  let confirming = $state(false);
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
      onreview();
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="flex flex-1 items-center gap-1 min-w-0 min-h-(--md-comp-icon-button-small-container-height)"
  role="group"
  aria-label="Voice message recording"
  onkeydown={handleKeydown}
>
  <IconButton
    title="Delete recording"
    disabled={phase === "stopping"}
    onclick={() => {
      if (recording) recorder.pause();
      confirming = true;
    }}
  >
    <Icon name="delete" />
  </IconButton>

  <span class="inline-flex items-center gap-2 px-1">
    <span
      class="flex-none size-(--app-record-indicator-size) rounded-full bg-error"
      class:dot-live={recording}
      class:dot-held={paused || ready}
      aria-hidden="true"
    ></span>
    <span
      class="min-w-[4ch] tabular-nums text-on-surface type-title-medium"
      role="timer"
      aria-label="Recorded time"
    >
      {formatDuration(recorder.elapsedMs)}
    </span>
  </span>

  <span
    class="wave flex flex-1 min-w-0 items-center px-2 h-(--app-voice-live-height) text-on-surface-variant"
    class:wave-held={!recording}
  >
    {#if ready && recorder.limitReached}
      <span class="truncate type-body-medium">Limit reached</span>
    {:else if phase === "requesting"}
      <span class="truncate type-body-medium">Starting the microphone…</span>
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

  <IconButton title="Stop and review" disabled={busy} onclick={onreview}>
    <Icon name="stop_circle" />
  </IconButton>
  <span class="inline-flex" bind:this={sendButton}>
    <IconButton variant="filled" title="Send voice message" disabled={busy} onclick={onsend}>
      <Icon name="send" filled />
    </IconButton>
  </span>

  <span class="sr-only" aria-live="polite">{announcement}</span>
</div>

<Dialog
  bind:open={confirming}
  role="alertdialog"
  headline="Delete recording?"
  dismissLabel="Keep"
  confirmLabel="Delete"
  onconfirm={() => {
    confirming = false;
    ondiscard();
  }}
>
  <p>This voice message hasn't been sent. You can't recover the recording once deleted.</p>
</Dialog>

<style>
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
  .wave {
    --wave-active: var(--md-sys-color-primary);
  }
  .wave-held {
    --wave-active: var(--md-sys-color-on-surface-variant);
  }
</style>
