<!--
  A row of a settings group for content a list item has no slot for: a
  slider, a picker, a text field, a log. It has the list item's surface,
  corners and side padding, so it sits in the group as one of its rows.
-->
<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    /** What the block holds, when its content does not say. */
    label?: string;
    children: Snippet;
  }

  const uid = $props.id();
  let { label, children }: Props = $props();
</script>

<div
  class="flex flex-col gap-3 py-4 px-(--md-comp-list-list-item-leading-space) rounded-(--md-comp-list-list-item-container-expressive-shape) bg-surface text-on-surface-variant"
  role={label ? "group" : undefined}
  aria-labelledby={label ? uid : undefined}
>
  {#if label}<span id={uid} class="text-on-surface type-body-large">{label}</span>{/if}
  {@render children()}
</div>
