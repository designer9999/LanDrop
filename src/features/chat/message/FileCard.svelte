<!--
  A file or folder as one object: its kind as an icon, its name, and its size
  and type under it. A button, so it opens from the keyboard too. Used in chat
  bubbles and in the composer's tray; callers may put a control (remove) at
  its trailing edge.

  In a bubble it is a block set into the bubble: a tint of the bubble's content
  colour, with the icon on the bubble's accent pair.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "$lib/ui/Icon.svelte";

  interface Props {
    name: string;
    /** Size and kind, for example "2.4 MB · PDF". */
    summary: string;
    icon: string;
    /** What pressing it does, for the accessible name: "Open", "Preview". */
    verb?: string;
    onclick?: (event: MouseEvent) => void;
    /** A control at the trailing edge, outside the card's own button. */
    action?: Snippet;
  }

  let { name, summary, icon, verb = "Open", onclick, action }: Props = $props();
</script>

<div class="file inset-tint">
  <button
    type="button"
    class="file-main state-layer focus-ring-inner"
    aria-label="{verb} {name}, {summary}"
    {onclick}
  >
    <span class="file-icon"><Icon name={icon} /></span>
    <span class="file-text">
      <span class="file-name type-title-small">{name}</span>
      <span class="file-summary type-body-small">{summary}</span>
    </span>
  </button>
  {#if action}
    <span class="file-action">{@render action()}</span>
  {/if}
</div>

<style>
  .file {
    display: flex;
    align-items: center;
    box-sizing: border-box;
    min-inline-size: 0;
    /* Fills a box of fixed height (the composer's tray); elsewhere its own height. */
    block-size: 100%;
    border-radius: var(--md-sys-shape-corner-medium);
    color: inherit;
    overflow: hidden;
  }
  .file-main {
    flex: 1;
    display: flex;
    align-items: center;
    gap: var(--md-sys-measurement-space150);
    min-inline-size: 0;
    min-block-size: var(--md-comp-list-list-item-one-line-container-height);
    padding: var(--md-sys-measurement-space100);
    padding-inline-end: var(--md-sys-measurement-space150);
    border: 0;
    border-radius: inherit;
    background-color: transparent;
    color: inherit;
    text-align: start;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .file-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    inline-size: var(--md-comp-list-list-item-leading-avatar-size);
    block-size: var(--md-comp-list-list-item-leading-avatar-size);
    border-radius: var(--md-sys-shape-corner-small);
    /* The bubble's accent pair; outside a bubble, the tonal pair. */
    background-color: var(--bubble-accent, var(--md-sys-color-secondary-container));
    color: var(--bubble-on-accent, var(--md-sys-color-on-secondary-container));
  }
  .file-text {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-inline-size: 0;
  }
  .file-name,
  .file-summary {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .file-summary {
    color: var(--bubble-meta, var(--md-sys-color-on-surface-variant));
    font-variant-numeric: tabular-nums;
  }
  .file-action {
    display: inline-flex;
    flex-shrink: 0;
    padding-inline-end: var(--md-sys-measurement-space50);
  }
</style>
