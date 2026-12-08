<!--
  One group of the settings page: a heading and a segmented list under it
  (Components/Lists.txt): rows 2dp apart, the group's large corners clipping
  the outer corners of its first and last row. Rows are ListItems, or
  SettingsBlocks for content a list item has no slot for. `note` is a line of
  explanation under the group.
-->
<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    title: string;
    id?: string;
    note?: Snippet;
    children: Snippet;
  }

  const uid = $props.id();
  let { title, id = uid, note, children }: Props = $props();
</script>

<section class="section" aria-labelledby="{id}-title" {id}>
  <h2 id="{id}-title" class="section-title type-title-small">{title}</h2>
  <div class="section-rows">{@render children()}</div>
  {#if note}
    <div class="section-note type-body-small">{@render note()}</div>
  {/if}
</section>

<style>
  .section {
    display: flex;
    flex-direction: column;
  }
  .section-title {
    margin: 0;
    padding: var(--md-sys-measurement-space100) var(--md-sys-measurement-space200);
    color: var(--md-sys-color-primary);
  }
  .section-rows {
    display: flex;
    flex-direction: column;
    gap: var(--md-comp-list-segmented-gap);
    border-radius: var(--md-comp-list-container-shape);
    overflow: hidden;
  }
  .section-note {
    padding: var(--md-sys-measurement-space100) var(--md-sys-measurement-space200) 0;
    color: var(--md-sys-color-on-surface-variant);
  }
  .section-note :global(p) {
    margin: 0;
  }
</style>
