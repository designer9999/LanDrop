<!--
  The one shared progress bar for transfers with peers that send no message ID
  (LanDrop 1.8): there is no bubble to draw their progress on.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import type { LegacyTransfer } from "$lib/chat/progress-tracker.svelte";
  import { fileSizeStr } from "$lib/utils/file-utils";

  interface Props {
    transfer: LegacyTransfer;
  }

  let { transfer }: Props = $props();

  const pct = $derived(
    transfer.total > 0 ? Math.round((transfer.bytes / transfer.total) * 100) : null,
  );
</script>

<div class="progress-bar" role="status">
  <div class="progress-bar-fill" style="width: {pct ?? 0}%"></div>
  <div class="progress-bar-content">
    <Icon name={transfer.direction === "send" ? "upload" : "download"} size={14} />
    <span class="truncate flex-1">
      {transfer.direction === "send" ? "Sending" : "Receiving"}
      {transfer.currentFile?.split("/").pop() ?? ""}
      {#if transfer.total}· {fileSizeStr(transfer.bytes)} of {fileSizeStr(transfer.total)}{/if}
    </span>
    {#if pct !== null}<span class="progress-pct">{pct}%</span>{/if}
  </div>
</div>

<style>
  .progress-bar {
    position: relative;
    overflow: hidden;
    border-top: 1px solid var(--md-sys-color-outline-variant);
  }
  .progress-bar-fill {
    position: absolute;
    inset: 0;
    background: color-mix(in srgb, var(--md-sys-color-primary) 15%, transparent);
    transition: width var(--md-spring-default-effects-dur) var(--md-spring-default-effects);
  }
  .progress-bar-content {
    position: relative;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 16px;
    font-size: 12px;
    color: var(--md-sys-color-primary);
  }
  .progress-pct {
    font-variant-numeric: tabular-nums;
    font-weight: 600;
    font-size: 11px;
  }
</style>
