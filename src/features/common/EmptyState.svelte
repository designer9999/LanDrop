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

<div
  class="flex flex-1 flex-col items-center justify-center-safe min-h-0 overflow-y-auto gap-2 p-(--md-spec-layout-margin) text-on-surface-variant text-center wrap-anywhere enter-fade"
>
  {#if mark}
    {@render mark()}
  {:else if icon}
    <span
      class="grid place-items-center shrink-0 size-18 mb-2 rounded-extra-large bg-secondary-container text-on-secondary-container"
    >
      <Icon name={icon} size={32} />
    </span>
  {/if}
  <h2 class="type-title-large text-on-surface">{title}</h2>
  {#if children}
    <div class="max-w-(--app-notice-text-max-width) type-body-medium">{@render children()}</div>
  {/if}
  {#if actions}
    <div class="flex flex-wrap justify-center gap-2 mt-2">{@render actions()}</div>
  {/if}
</div>
