<script lang="ts">
  import { choiceGroup } from "./choice-group";
  import { swatchColumns } from "./swatch-columns";
  import { tooltip } from "./tooltip-state.svelte";

  interface Props {
    label: string;
    colors: readonly { name: string; color: string }[];
    selected: number;
    onchange: (index: number) => void;
  }

  let { label, colors, selected, onchange }: Props = $props();
  let available = $state<number>();
  const columns = $derived(swatchColumns(available ?? Infinity, colors.length));
</script>

<div>
  <!-- Measure a fixed-height sibling so a change in row count cannot resize the observed box. -->
  <div bind:clientWidth={available}></div>
  <div
    class="swatches grid gap-y-2 justify-between"
    style:--columns={columns}
    role="group"
    aria-label={label}
    {@attach choiceGroup}
  >
    {#each colors as item, index (item.color)}
      <button
        type="button"
        class="touch-target color-swatch"
        style:background-color={item.color}
        aria-label={item.name}
        aria-pressed={index === selected}
        onclick={() => onchange(index)}
        {@attach tooltip(item.name)}
      ></button>
    {/each}
  </div>
</div>

<style>
  .swatches {
    grid-template-columns: repeat(var(--columns), var(--app-swatch-size));
    max-inline-size: calc(
      var(--columns) * var(--app-swatch-size) + (var(--columns) - 1) *
        var(--md-sys-measurement-space200)
    );
  }
</style>
