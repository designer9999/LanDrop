<script lang="ts">
  import type { Snippet } from "svelte";
  let { note, children }: { note?: Snippet; children: Snippet } = $props();
</script>

<div class="segmented-list">{@render children()}</div>
{#if note}
  <div class="px-4 py-3 type-body-small text-on-surface-variant">{@render note()}</div>
{/if}
