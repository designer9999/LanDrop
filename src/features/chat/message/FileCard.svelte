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
    expanded?: boolean;
    onclick?: (event: MouseEvent) => void;
    /** A control at the trailing edge, outside the card's own button. */
    action?: Snippet;
  }

  let { name, summary, icon, verb = "Open", expanded, onclick, action }: Props = $props();
</script>

<div class="flex items-center min-w-0 h-full rounded-medium overflow-hidden inset-tint">
  <button
    type="button"
    class="file-main flex flex-1 min-w-0 items-center gap-3 p-2 pe-3 min-h-(--md-comp-list-list-item-one-line-container-height) rounded-medium text-start cursor-pointer state-layer focus-ring-inner"
    aria-expanded={expanded}
    aria-label="{verb} {name}, {summary}"
    {onclick}
  >
    <span
      class="file-icon grid place-items-center shrink-0 size-(--md-comp-list-list-item-leading-avatar-size) rounded-small"
    >
      <Icon name={icon} />
    </span>
    <span class="flex flex-col flex-1 min-w-0">
      <span class="truncate type-title-small">{name}</span>
      <span class="file-summary truncate tabular-nums type-body-small">{summary}</span>
    </span>
  </button>
  {#if action}
    <span class="inline-flex shrink-0 pe-1">{@render action()}</span>
  {/if}
</div>

<style>
  .file-main {
    -webkit-tap-highlight-color: transparent;
  }
  .file-icon {
    /* The bubble's accent pair; outside a bubble, the tonal pair. */
    background-color: var(--bubble-accent, var(--md-sys-color-secondary-container));
    color: var(--bubble-on-accent, var(--md-sys-color-on-secondary-container));
  }
  .file-summary {
    color: var(--bubble-meta, var(--md-sys-color-on-surface-variant));
  }
</style>
