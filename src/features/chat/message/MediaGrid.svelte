<!--
  The images and videos of a message, as a grid of up to four tiles; the last
  tile counts the rest. The modifier selectors below look at classes set on the
  bubble (MessageBubble).
-->
<script lang="ts">
  import MediaThumb from "./MediaThumb.svelte";
  import type { MessageAttachment } from "$lib/state/model";

  interface Props {
    items: MessageAttachment[];
    onopen: (item: MessageAttachment) => void;
  }

  let { items, onopen }: Props = $props();

  const visible = $derived(items.slice(0, 4));
  const hidden = $derived(items.length - visible.length);
</script>

<div class="media media-{Math.min(visible.length, 4)}">
  {#each visible as item, index (item.path + index)}
    <div class="media-cell">
      <MediaThumb
        attachment={item}
        large={visible.length === 1}
        overlay={index === visible.length - 1 && hidden > 0 ? `+${hidden}` : undefined}
        onopen={() => onopen(item)}
      />
    </div>
  {/each}
</div>

<style>
  .media {
    display: grid;
    gap: 2px;
    margin: -8px -12px 6px;
    border-radius: inherit;
    overflow: hidden;
  }
  :global(.bubble-media) .media {
    margin: 0;
  }
  .media-1 {
    grid-template-columns: 1fr;
  }
  .media-2 {
    grid-template-columns: 1fr 1fr;
    grid-auto-rows: 150px;
  }
  .media-3 {
    grid-template-columns: 1fr 1fr;
    grid-auto-rows: 120px;
  }
  .media-3 .media-cell:first-child {
    grid-row: span 2;
  }
  .media-4 {
    grid-template-columns: 1fr 1fr;
    grid-auto-rows: 120px;
  }
  .media-cell {
    min-width: 0;
    min-height: 0;
  }
  :global(.bubble:not(.bubble-media)) .media {
    width: calc(100% + 24px);
    min-width: 240px;
  }
</style>
