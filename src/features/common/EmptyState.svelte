<!--
  What a screen shows when it has nothing to list: what is going on, and what
  to do next. An icon in a tonal mark, one line of headline, a sentence or two
  of body, and optionally the action that moves things along.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "$lib/ui/Icon.svelte";

  interface Props {
    icon?: string;
    title: string;
    /** In place of the icon: a loading indicator, a picture. */
    mark?: Snippet;
    /** The explanation under the headline. */
    children?: Snippet;
    /** Buttons under the explanation. */
    actions?: Snippet;
  }

  let { icon, title, mark, children, actions }: Props = $props();
</script>

<div class="empty enter-fade">
  {#if mark}
    {@render mark()}
  {:else if icon}
    <span class="empty-mark"><Icon name={icon} size={32} /></span>
  {/if}
  <h2 class="type-title-large text-on-surface">{title}</h2>
  {#if children}
    <div class="empty-body type-body-medium">{@render children()}</div>
  {/if}
  {#if actions}
    <div class="empty-actions">{@render actions()}</div>
  {/if}
</div>

<style>
  .empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--md-sys-measurement-space100);
    min-block-size: 0;
    padding: var(--md-spec-layout-margin);
    color: var(--md-sys-color-on-surface-variant);
    text-align: center;
  }
  .empty h2 {
    margin: 0;
  }
  .empty-mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    inline-size: var(--md-sys-measurement-space900);
    block-size: var(--md-sys-measurement-space900);
    margin-block-end: var(--md-sys-measurement-space100);
    border-radius: var(--md-sys-shape-corner-extra-large);
    background-color: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }
  .empty-body {
    max-inline-size: var(--app-notice-text-max-width);
  }
  .empty-body :global(p) {
    margin: 0;
  }
  .empty-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: var(--md-sys-measurement-space100);
    margin-block-start: var(--md-sys-measurement-space100);
  }
</style>
