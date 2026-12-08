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

<div class="block" role={label ? "group" : undefined} aria-labelledby={label ? uid : undefined}>
  {#if label}<span id={uid} class="block-label type-body-large">{label}</span>{/if}
  {@render children()}
</div>

<style>
  .block {
    display: flex;
    flex-direction: column;
    gap: var(--md-sys-measurement-space150);
    padding: var(--md-sys-measurement-space200) var(--md-comp-list-list-item-leading-space);
    border-radius: var(--md-comp-list-list-item-container-expressive-shape);
    background-color: var(--md-sys-color-surface);
    color: var(--md-sys-color-on-surface-variant);
  }
  .block-label {
    color: var(--md-sys-color-on-surface);
  }
</style>
