<!--
  The pictures and videos of a message, as a grid of up to four tiles; the
  last tile counts the rest. One tile takes the picture's own shape; two sit
  side by side; three put the first one tall beside the other two; four make a
  square. The grid fills the bubble's width and the bubble clips its corners.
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

<div class="grid grid-{visible.length}">
  {#each visible as item, index (item.path + index)}
    <div class="cell">
      <MediaThumb
        attachment={item}
        large={visible.length === 1}
        more={index === visible.length - 1 ? hidden : 0}
        onopen={() => onopen(item)}
      />
    </div>
  {/each}
</div>

<style>
  .grid {
    display: grid;
    gap: var(--app-bubble-media-gap);
    grid-template-columns: 1fr 1fr;
    grid-auto-rows: var(--app-bubble-media-row-height);
  }
  .grid-1 {
    grid-template-columns: 1fr;
    grid-auto-rows: auto;
  }
  .grid-3 .cell:first-child {
    grid-row: span 2;
  }
  .cell {
    min-inline-size: 0;
    min-block-size: 0;
  }
</style>
