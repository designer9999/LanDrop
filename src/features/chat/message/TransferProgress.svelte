<!--
  Live progress of a message's attachments: a linear progress indicator, the
  bytes and files so far, the current rate, and Cancel for a send that can
  still be stopped. Drawn in the bubble's own content colour, so it reads on
  any bubble.
-->
<script lang="ts">
  import Button from "$lib/ui/Button.svelte";
  import ProgressIndicator from "$lib/ui/ProgressIndicator.svelte";
  import type { MessageProgress } from "$lib/state/model";
  import { fileSizeStr } from "$lib/utils/file-utils";

  interface Props {
    progress: MessageProgress;
    /** What is happening, for assistive technology: "Sending" or "Receiving". */
    label: string;
    /** Present while the transfer is ours to cancel. */
    oncancel?: () => void;
  }

  let { progress, label, oncancel }: Props = $props();

  const known = $derived(progress.total > 0);
  const amount = $derived(
    known
      ? `${fileSizeStr(progress.bytes)} of ${fileSizeStr(progress.total)}`
      : fileSizeStr(progress.bytes),
  );
  const details = $derived(
    [
      progress.totalFiles > 1 ? `${progress.files}/${progress.totalFiles} files` : "",
      progress.rateBps ? `${fileSizeStr(Math.round(progress.rateBps))}/s` : "",
    ].filter(Boolean),
  );
</script>

<div class="transfer">
  <ProgressIndicator
    value={known ? progress.bytes : undefined}
    max={known ? progress.total : 1}
    aria-label={label}
    aria-valuetext={amount}
  />
  <div class="transfer-line type-body-small">
    <span class="transfer-amount">
      {amount}{#each details as detail (detail)}<span class="transfer-detail">{detail}</span>{/each}
    </span>
    {#if oncancel}
      <Button variant="text" size="xsmall" inherit onclick={oncancel}>Cancel</Button>
    {/if}
  </div>
</div>

<style>
  .transfer {
    --progress-indicator-color: currentColor;
    --progress-indicator-track-color: color-mix(
      in srgb,
      currentColor calc(var(--app-track-tint-opacity) * 100%),
      transparent
    );
    display: flex;
    flex-direction: column;
    gap: var(--md-sys-measurement-space50);
    min-inline-size: min(var(--app-file-row-min-width), 100%);
    padding-block-start: var(--md-sys-measurement-space50);
  }
  .transfer-line {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--md-sys-measurement-space100);
    min-block-size: var(--md-comp-button-xsmall-container-height);
    font-variant-numeric: tabular-nums;
  }
  .transfer-amount {
    display: flex;
    flex-wrap: wrap;
    column-gap: var(--md-sys-measurement-space50);
  }
  .transfer-detail::before {
    content: "· ";
  }
</style>
