<!-- M3 search app bar shared by devices, conversations and settings. -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import IconButton from "./IconButton.svelte";
  import Icon from "./Icon.svelte";

  interface Props {
    value: string;
    label: string;
    count?: number | null;
    onclose?: () => void;
    onsubmit?: () => void;
    trailing?: Snippet;
  }

  let { value = $bindable(""), label, count, onclose, onsubmit, trailing }: Props = $props();
  let field: HTMLInputElement;

  export function focus() {
    field?.focus();
    field?.select();
  }

  function clear() {
    value = "";
    focus();
  }

  function keydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === "Escape" && (value || onclose)) {
      event.preventDefault();
      if (onclose) onclose();
      else clear();
    } else if (event.key === "Enter" && onsubmit) {
      event.preventDefault();
      onsubmit();
    }
  }
</script>

<div
  class="search flex items-center shrink-0 min-w-0 gap-2 rounded-full px-2 text-on-surface-variant"
>
  {#if onclose}
    <IconButton title="Close search" onclick={onclose}><Icon name="arrow_back" /></IconButton>
  {:else}
    <span class="flex mx-2"><Icon name="search" /></span>
  {/if}
  <input
    type="search"
    bind:this={field}
    bind:value
    class="min-w-0 flex-1 select-text type-body-large text-on-surface"
    aria-label={label}
    placeholder={label}
    autocomplete="off"
    spellcheck="false"
    onkeydown={keydown}
  />
  <span class="type-label-medium tabular-nums" role="status">
    {#if count != null && value.trim()}{count}<span class="sr-only">
        {count === 1 ? " result" : " results"}
      </span>{/if}
  </span>
  {#if value}
    <IconButton title="Clear search text" onclick={clear}><Icon name="close" /></IconButton>
  {/if}
  {@render trailing?.()}
</div>

<style>
  .search {
    min-height: var(--md-comp-app-bar-small-search-container-height);
    background: var(--search-surface, var(--md-sys-color-surface-container-high));
  }
  .search:focus-within {
    outline: var(--md-comp-outlined-text-field-outline-width) solid var(--md-sys-color-primary);
  }
  .search:has(input:focus-visible) {
    outline-width: var(--md-sys-state-focus-indicator-thickness);
    outline-offset: var(--md-sys-state-focus-indicator-inner-offset);
  }
  input {
    outline: none;
    caret-color: var(--md-sys-color-primary);
  }
  input::placeholder {
    color: var(--md-sys-color-on-surface-variant);
  }
  input::-webkit-search-cancel-button {
    display: none;
  }
</style>
