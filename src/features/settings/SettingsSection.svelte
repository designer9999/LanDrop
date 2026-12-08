<!--
  One card of the settings page: an icon and a title, and either a body that
  is always shown or one that opens and closes under the header.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import Card from "$lib/ui/Card.svelte";
  import Icon from "$lib/ui/Icon.svelte";

  interface Props {
    icon: string;
    title: string;
    /** The header opens and closes the body. Without it the body is always shown. */
    collapsible?: boolean;
    open?: boolean;
    /** Gap and top margin of the body of a collapsible section. */
    bodyClass?: string;
    bodyStyle?: string;
    /** Pull the header two pixels into the card's padding, as every section but About does. */
    tight?: boolean;
    /** Shown after the title (the debug log's entry count). */
    badge?: Snippet;
    children: Snippet;
  }

  let {
    icon,
    title,
    collapsible = false,
    open = $bindable(false),
    bodyClass = "gap-4 mt-4",
    bodyStyle,
    tight = true,
    badge,
    children,
  }: Props = $props();
</script>

<Card variant="elevated">
  {#if collapsible}
    <button
      class={[
        "w-full flex items-center gap-2 text-on-surface text-sm font-medium",
        "cursor-pointer border-none bg-transparent p-0",
        tight && "-my-0.5",
      ]}
      onclick={() => (open = !open)}
    >
      <span class="text-primary"><Icon name={icon} size={20} /></span>
      {title}
      {@render badge?.()}
      <span class="flex-1"></span>
      <span class="text-on-surface-variant section-arrow" class:section-arrow-open={open}>
        <Icon name="expand_more" size={20} />
      </span>
    </button>

    {#if open}
      <div class="flex flex-col {bodyClass} section-enter" style={bodyStyle}>
        {@render children()}
      </div>
    {/if}
  {:else}
    <div class="flex items-center gap-2 text-on-surface text-sm font-medium">
      <span class="text-primary"><Icon name={icon} size={20} /></span>
      {title}
    </div>
    {@render children()}
  {/if}
</Card>

<style>
  .section-arrow {
    display: flex;
    align-items: center;
    justify-content: center;
    transition: transform var(--md-spring-fast-spatial-dur) var(--md-spring-fast-spatial);
  }
  .section-arrow-open {
    transform: rotate(180deg);
  }
  .section-enter {
    animation: section-slide var(--md-spring-fast-spatial-dur) var(--md-spring-fast-spatial) both;
  }
  @keyframes section-slide {
    from {
      opacity: 0;
      transform: translateY(-8px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }
</style>
