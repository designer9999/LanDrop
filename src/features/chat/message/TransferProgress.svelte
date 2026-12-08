<!--
  Live progress of a message's attachments: a bar, bytes and files so far, the
  current rate, and Cancel for a send that can still be stopped. The modifier
  selector below looks at a class set on the bubble (MessageBubble).
-->
<script lang="ts">
  import type { MessageProgress } from "$lib/state/model";
  import { fileSizeStr } from "$lib/utils/file-utils";

  interface Props {
    progress: MessageProgress;
    /** Present while the transfer is ours to cancel. */
    oncancel?: () => void;
  }

  let { progress, oncancel }: Props = $props();

  const pct = $derived(
    progress.total > 0 ? Math.min(100, (progress.bytes / progress.total) * 100) : null,
  );
</script>

<div
  class="progress"
  role="progressbar"
  aria-valuenow={pct ?? undefined}
  aria-valuemin={0}
  aria-valuemax={100}
>
  <div class="progress-track">
    <div
      class="progress-fill"
      class:progress-indeterminate={pct === null}
      style:width="{pct ?? 30}%"
    ></div>
  </div>
  <div class="progress-meta">
    <span>
      {fileSizeStr(progress.bytes)}{progress.total ? ` of ${fileSizeStr(progress.total)}` : ""}
      {#if progress.totalFiles > 1}· {progress.files}/{progress.totalFiles} files{/if}
      {#if progress.rateBps}· {fileSizeStr(Math.round(progress.rateBps))}/s{/if}
    </span>
    {#if oncancel}
      <button class="progress-cancel" onclick={oncancel}>Cancel</button>
    {/if}
  </div>
</div>

<style>
  .progress {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 220px;
    margin: 4px 0 2px;
  }
  :global(.bubble-media) .progress {
    padding: 0 10px 28px;
  }
  .progress-track {
    height: 4px;
    border-radius: 2px;
    background: color-mix(in srgb, currentColor 18%, transparent);
    overflow: hidden;
  }
  .progress-fill {
    height: 100%;
    border-radius: 2px;
    background: var(--md-sys-color-primary);
    transition: width 200ms linear;
  }
  .progress-indeterminate {
    animation: indeterminate 1.2s ease-in-out infinite;
  }
  @keyframes indeterminate {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(340%);
    }
  }
  .progress-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 12px;
    opacity: 0.85;
    font-variant-numeric: tabular-nums;
  }
  .progress-cancel {
    border: none;
    background: transparent;
    color: inherit;
    font: inherit;
    font-weight: 600;
    cursor: pointer;
    padding: 2px 6px;
    border-radius: 8px;
  }
  .progress-cancel:hover {
    background: color-mix(in srgb, currentColor 10%, transparent);
  }
</style>
