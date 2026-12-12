<script lang="ts">
  import Button from "$lib/ui/Button.svelte";
  import ProgressIndicator from "$lib/ui/ProgressIndicator.svelte";
  import type { MessageProgress } from "$lib/state/model";
  import { transferSummary } from "$lib/chat/transfer-summary";

  let {
    progress,
    sending,
    oncancel,
  }: { progress?: MessageProgress; sending: boolean; oncancel: () => void } = $props();
  const summary = $derived(progress && transferSummary(progress, sending));
  const label = $derived(summary?.label ?? (sending ? "Preparing to send…" : "Receiving files…"));
</script>

<div class="transfer flex flex-col gap-2 py-1 tabular-nums">
  <div class="flex items-center justify-between gap-2">
    <span class="type-label-large">{label}</span>
    {#if sending}
      <Button variant="text" size="xsmall" inherit aria-label="Cancel transfer" onclick={oncancel}>
        Cancel
      </Button>
    {/if}
  </div>
  <ProgressIndicator
    value={summary?.value}
    max={summary?.max}
    aria-label={label}
    aria-valuetext={summary?.details}
  />
  {#if summary}<span class="type-body-small">{summary.details}</span>{/if}
</div>

<style>
  .transfer {
    --progress-indicator-color: currentColor;
    --progress-indicator-track-color: color-mix(
      in srgb,
      currentColor calc(var(--app-track-tint-opacity) * 100%),
      transparent
    );
    min-inline-size: min(var(--app-file-row-min-width), 100%);
  }
</style>
