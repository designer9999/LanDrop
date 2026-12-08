<!--
  The one shared progress bar for transfers with peers that send no message ID
  (LanDrop 1.8): there is no bubble to draw their progress on.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import ProgressIndicator from "$lib/ui/ProgressIndicator.svelte";
  import type { LegacyTransfer } from "$lib/chat/progress-tracker.svelte";
  import { fileNameFromPath, fileSizeStr } from "$lib/utils/file-utils";

  interface Props {
    transfer: LegacyTransfer;
  }

  let { transfer }: Props = $props();

  const known = $derived(transfer.total > 0);
  const percent = $derived(known ? Math.round((transfer.bytes / transfer.total) * 100) : null);
  const verb = $derived(transfer.direction === "send" ? "Sending" : "Receiving");
  const fileName = $derived(transfer.currentFile ? fileNameFromPath(transfer.currentFile) : "");
  const label = $derived(fileName ? `${verb} ${fileName}` : `${verb} files`);
</script>

<div class="transfer enter-rise" role="status">
  <span class="transfer-icon">
    <Icon name={transfer.direction === "send" ? "upload" : "download"} size={20} />
  </span>
  <div class="transfer-body">
    <div class="transfer-line type-body-small">
      <span class="transfer-name">{label}</span>
      <span class="transfer-amount">
        {#if known}
          {fileSizeStr(transfer.bytes)} of {fileSizeStr(transfer.total)} · {percent}%
        {:else}
          {fileSizeStr(transfer.bytes)}
        {/if}
      </span>
    </div>
    <ProgressIndicator
      value={known ? transfer.bytes : undefined}
      max={known ? transfer.total : 1}
      aria-label={label}
    />
  </div>
</div>

<style>
  .transfer {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: var(--md-sys-measurement-space150);
    padding: var(--md-sys-measurement-space100) var(--md-spec-layout-margin-compact);
    background-color: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-on-surface-variant);
  }
  .transfer-icon {
    display: inline-flex;
    color: var(--md-sys-color-primary);
  }
  .transfer-body {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: var(--md-sys-measurement-space75);
    min-inline-size: 0;
  }
  .transfer-line {
    display: flex;
    justify-content: space-between;
    gap: var(--md-sys-measurement-space150);
  }
  .transfer-name {
    min-inline-size: 0;
    overflow: hidden;
    color: var(--md-sys-color-on-surface);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .transfer-amount {
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
  }
</style>
