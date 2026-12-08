<!--
  Material 3 card (Components/Cards.txt, token sets "Card - Elevated",
  "Card - Filled", "Card - Outlined").

  Medium corners and 16dp padding. Elevated: surface-container-low at level
  1. Filled: surface-container-highest. Outlined: surface with a 1dp
  outline-variant outline. With `onclick` the whole card is one action: it
  takes an on-surface state layer, rises one level when hovered, shows the
  focus indicator and answers Enter and Space. Disabled cards drop to 38%.
-->
<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    variant?: "elevated" | "filled" | "outlined";
    /** Makes the whole card one action. */
    onclick?: (event: MouseEvent | KeyboardEvent) => void;
    disabled?: boolean;
    /** The accessible name of an interactive card whose content does not name it. */
    "aria-label"?: string;
    class?: string;
    children: Snippet;
  }

  let {
    variant = "filled",
    onclick,
    disabled = false,
    "aria-label": ariaLabel,
    class: className = "",
    children,
  }: Props = $props();

  const interactive = $derived(!!onclick && !disabled);

  function handleKeydown(event: KeyboardEvent) {
    if (event.target !== event.currentTarget) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onclick?.(event);
  }
</script>

<!--
  bg-surface-container-low and shadow-level1 on the elevated style are
  DEPRECATED hooks: App.svelte's translucent-window styles select on them.
-->
{#if onclick}
  <div
    class="card card-{variant} card-interactive state-layer {className}"
    class:card-disabled={disabled}
    class:bg-surface-container-low={variant === "elevated"}
    class:shadow-level1={variant === "elevated"}
    role="button"
    tabindex={interactive ? 0 : -1}
    aria-disabled={disabled || undefined}
    aria-label={ariaLabel}
    onclick={(event) => interactive && onclick(event)}
    onkeydown={(event) => interactive && handleKeydown(event)}
  >
    {@render children()}
  </div>
{:else}
  <div
    class="card card-{variant} {className}"
    class:card-disabled={disabled}
    class:bg-surface-container-low={variant === "elevated"}
    class:shadow-level1={variant === "elevated"}
  >
    {@render children()}
  </div>
{/if}

<style>
  .card {
    --_container: var(--md-sys-color-surface-container-highest);
    --_outline: transparent;
    --_shadow: var(--app-shadow-level0);
    --_shadow-hover: var(--app-shadow-level1);
    position: relative;
    box-sizing: border-box;
    /* 16dp from the container's edge, of which the outline is a part. */
    padding: calc(var(--md-spec-card-padding) - var(--md-comp-outlined-card-outline-width));
    border: var(--md-comp-outlined-card-outline-width) solid var(--_outline);
    border-radius: var(--md-comp-filled-card-container-shape);
    background-color: var(--_container);
    color: var(--md-sys-color-on-surface);
    box-shadow: var(--_shadow);
    transition: box-shadow var(--app-motion-spring-fast-effects);
  }
  .card-elevated {
    --_container: var(--md-sys-color-surface-container-low);
    --_shadow: var(--app-shadow-level1);
    --_shadow-hover: var(--app-shadow-level2);
  }
  .card-outlined {
    --_container: var(--md-sys-color-surface);
    --_outline: var(--md-sys-color-outline-variant);
  }

  .card-interactive {
    --state-layer-color: var(--md-sys-color-on-surface);
    cursor: pointer;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
  }
  /* The state layer covers the outline too. */
  .card-interactive::after {
    inset: calc(-1 * var(--md-comp-outlined-card-outline-width));
  }
  @media (hover: hover) {
    .card-interactive:not(.card-disabled):hover {
      box-shadow: var(--_shadow-hover);
    }
  }
  .card-outlined.card-interactive:focus-visible {
    --_outline: var(--md-sys-color-on-surface);
  }

  .card-disabled {
    opacity: var(--md-comp-filled-card-disabled-container-opacity);
    cursor: not-allowed;
  }
</style>
