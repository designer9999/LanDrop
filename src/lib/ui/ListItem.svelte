<!--
  Material 3 Expressive list item (Components/Lists.txt, token set
  "List - Common").

  56dp for one line, 72dp for two, 88dp for three; 16dp side padding, 10dp
  above and below, 12dp between slots. Label in body-large, supporting text
  in body-medium, overline and trailing text in label-small. Corners are
  extra-small at rest, medium when hovered and large when focused, pressed or
  selected; `position` gives the first and last item of a group the group's
  16dp outer corners. A selected item is secondary-container. State layers
  are on-surface, and the focus indicator is drawn inside the item's edge.

  With `onclick` the item is a button, with `href` a link; otherwise it is
  plain content. Put avatars, icons, switches or icon buttons in the
  `leading` and `trailing` slots; an interactive item should not contain
  another control. `supporting` replaces `supportingText` when the line needs
  more than plain text (an icon, an emphasised word).
-->
<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    /** The label text. */
    children: Snippet;
    overline?: string;
    supportingText?: string;
    /** The supporting line as content, in place of `supportingText`. */
    supporting?: Snippet;
    /** Short text at the trailing edge, such as a time or a count. */
    trailingText?: string;
    leading?: Snippet;
    trailing?: Snippet;
    /** Lines of text the item is sized for. Default: 2 with supporting text, otherwise 1. */
    lines?: 1 | 2 | 3;
    selected?: boolean;
    disabled?: boolean;
    /** Where the item sits in its group, for the group's outer corners. */
    position?: "first" | "middle" | "last" | "only";
    onclick?: (event: MouseEvent) => void;
    href?: string;
    /** For an item that is the current page or conversation of a navigation list. */
    "aria-current"?: "page" | "true";
    "aria-label"?: string;
    /** For a button item that shows and hides content below it. */
    "aria-expanded"?: boolean;
    "aria-controls"?: string;
    class?: string;
  }

  let {
    children,
    overline,
    supportingText,
    supporting,
    trailingText,
    leading,
    trailing,
    lines,
    selected = false,
    disabled = false,
    position = "middle",
    onclick,
    href,
    "aria-current": ariaCurrent,
    "aria-label": ariaLabel,
    "aria-expanded": ariaExpanded,
    "aria-controls": ariaControls,
    class: className = "",
  }: Props = $props();

  const lineCount = $derived(lines ?? (supportingText || supporting ? 2 : 1));
  const classes = $derived([
    "list-item",
    `list-item-lines-${lineCount}`,
    `list-item-${position}`,
    selected && "list-item-selected",
    disabled && "list-item-disabled",
    className,
  ]);
</script>

{#snippet content()}
  {#if leading}<span class="list-item-leading">{@render leading()}</span>{/if}
  <span class="list-item-text">
    {#if overline}<span class="list-item-overline">{overline}</span>{/if}
    <span class="list-item-label">{@render children()}</span>
    {#if supporting}
      <span class="list-item-supporting">{@render supporting()}</span>
    {:else if supportingText}
      <span class="list-item-supporting">{supportingText}</span>
    {/if}
  </span>
  {#if trailingText}<span class="list-item-trailing-text">{trailingText}</span>{/if}
  {#if trailing}<span class="list-item-trailing">{@render trailing()}</span>{/if}
{/snippet}

{#if href && !disabled}
  <a
    class={[classes, "list-item-interactive state-layer focus-ring-inner"]}
    {href}
    aria-current={ariaCurrent ?? (selected ? "true" : undefined)}
    aria-label={ariaLabel}
    {onclick}
  >
    {@render content()}
  </a>
{:else if onclick}
  <button
    type="button"
    class={[classes, "list-item-interactive state-layer focus-ring-inner"]}
    {disabled}
    aria-current={ariaCurrent ?? (selected ? "true" : undefined)}
    aria-label={ariaLabel}
    aria-expanded={ariaExpanded}
    aria-controls={ariaControls}
    {onclick}
  >
    {@render content()}
  </button>
{:else}
  <div class={classes} aria-disabled={disabled || undefined} aria-label={ariaLabel}>
    {@render content()}
  </div>
{/if}

<style>
  .list-item {
    --_container: var(--md-sys-color-surface);
    --_label: var(--md-sys-color-on-surface);
    --_supporting: var(--md-sys-color-on-surface-variant);
    --_icon: var(--md-sys-color-on-surface-variant);
    --_shape: var(--md-comp-list-list-item-container-expressive-shape);
    --_shape-start: var(--_shape);
    --_shape-end: var(--_shape);
    --state-layer-color: var(--md-sys-color-on-surface);

    display: flex;
    align-items: center;
    gap: var(--md-comp-list-list-item-between-space);
    box-sizing: border-box;
    inline-size: 100%;
    min-block-size: var(--md-comp-list-list-item-one-line-container-height);
    margin: 0;
    padding-block: var(--md-comp-list-list-item-top-space)
      var(--md-comp-list-list-item-bottom-space);
    padding-inline: var(--md-comp-list-list-item-leading-space)
      var(--md-comp-list-list-item-trailing-space);
    border: 0;
    border-start-start-radius: var(--_shape-start);
    border-start-end-radius: var(--_shape-start);
    border-end-start-radius: var(--_shape-end);
    border-end-end-radius: var(--_shape-end);
    background-color: var(--_container);
    color: var(--_label);
    font: var(--md-sys-typescale-body-large);
    letter-spacing: var(--md-sys-typescale-body-large-tracking);
    text-align: start;
    text-decoration: none;
    transition:
      border-radius var(--app-motion-spring-fast-spatial),
      background-color var(--app-motion-spring-fast-effects),
      color var(--app-motion-spring-fast-effects);
  }
  .list-item-lines-2 {
    min-block-size: var(--md-comp-list-list-item-two-line-container-height);
  }
  .list-item-lines-3 {
    min-block-size: var(--md-comp-list-list-item-three-line-container-height);
    align-items: flex-start;
  }
  /* The outer corners of a group. */
  .list-item-first,
  .list-item-only {
    --_shape-start: var(--md-spec-list-item-outer-corner);
  }
  .list-item-last,
  .list-item-only {
    --_shape-end: var(--md-spec-list-item-outer-corner);
  }

  .list-item-leading,
  .list-item-trailing {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    color: var(--_icon);
  }
  .list-item-text {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-inline-size: 0;
  }
  .list-item-label,
  .list-item-supporting,
  .list-item-overline {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .list-item-overline,
  .list-item-trailing-text {
    color: var(--_supporting);
    font: var(--md-sys-typescale-label-small);
    letter-spacing: var(--md-sys-typescale-label-small-tracking);
  }
  .list-item-trailing-text {
    flex-shrink: 0;
  }
  .list-item-supporting {
    color: var(--_supporting);
    font: var(--md-sys-typescale-body-medium);
    letter-spacing: var(--md-sys-typescale-body-medium-tracking);
  }
  /* Let settings descriptions wrap without truncating an explanation or path. */
  :global([data-settings]) .list-item-label,
  :global([data-settings]) .list-item-supporting {
    display: block;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  :global([data-settings]) .list-item-disabled .list-item-supporting {
    color: var(--md-sys-color-on-surface-variant);
  }
  /* Three lines: the supporting text takes the two below the label. */
  .list-item-lines-3:not(:global([data-settings] *)) .list-item-supporting {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    white-space: normal;
  }

  .list-item-interactive {
    cursor: pointer;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
  }
  @media (hover: hover) {
    .list-item-interactive:hover:not(:disabled) {
      --_shape-start: var(--md-comp-list-list-item-hovered-container-expressive-shape);
      --_shape-end: var(--md-comp-list-list-item-hovered-container-expressive-shape);
    }
  }
  .list-item-interactive:focus-visible,
  .list-item-interactive:active:not(:disabled),
  .list-item-selected,
  .list-item-selected.list-item-interactive:hover {
    --_shape-start: var(--md-comp-list-list-item-selected-container-expressive-shape);
    --_shape-end: var(--md-comp-list-list-item-selected-container-expressive-shape);
  }
  .list-item-selected {
    --_container: var(--md-sys-color-secondary-container);
    --_label: var(--md-sys-color-on-secondary-container);
    --_supporting: var(--md-sys-color-on-secondary-container);
    --_icon: var(--md-sys-color-on-secondary-container);
  }
  .list-item-disabled {
    --_disabled: color-mix(
      in srgb,
      var(--md-sys-color-on-surface)
        calc(var(--md-comp-list-list-item-disabled-label-text-opacity) * 100%),
      transparent
    );
    --_label: var(--_disabled);
    --_supporting: var(--_disabled);
    --_icon: var(--_disabled);
    cursor: not-allowed;
  }

  /* Reduced motion: the corners change with the state but do not animate. */
  @media (prefers-reduced-motion: reduce) {
    .list-item {
      transition:
        background-color var(--app-motion-spring-fast-effects),
        color var(--app-motion-spring-fast-effects);
    }
  }
</style>
