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

<div
  class="flex items-center shrink-0 gap-3 py-2 px-(--md-spec-layout-margin-compact) text-on-surface-variant bg-surface-container enter-rise"
  role="status"
>
  <span class="inline-flex text-primary">
    <Icon name={transfer.direction === "send" ? "upload" : "download"} size={20} />
  </span>
  <div class="flex flex-col flex-1 gap-1.5 min-w-0">
    <div class="flex justify-between gap-3 type-body-small">
      <span class="min-w-0 truncate text-on-surface">{label}</span>
      <span class="shrink-0 tabular-nums">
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
