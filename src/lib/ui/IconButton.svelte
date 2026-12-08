<!--
  Material 3 Expressive icon button (Components/Icon-Buttons.txt, Specs).

  Colour styles: standard (no container), filled, tonal, outlined — token
  sets "Icon button - Color - *". Sizes and widths: "Icon button - Size - *".
  Extra small and small keep a 48dp target around the smaller container.
  Toggle: pass `selected` (true or false). The button then reports
  aria-pressed, takes the toggle colours of its style, fills its icon and
  morphs between round and square. Pressed: morphs toward the pressed shape.
  An icon has no text, so `title` or `aria-label` is required. `title` is
  shown as a Material tooltip and is also the accessible name; give both when
  the name says more than the tooltip should ("Conversations, 3 unread").

  `inherit` is for a standard icon button inside a coloured container (a chat
  bubble, a banner): the icon takes the colour of the text around it.

  `bold` draws the icon at 40dp, the extra-large size's icon and one of the
  optical sizes Material Symbols are drawn for, in the same container (the
  side padding gives way so the shape stays as wide as it is tall). The icon
  font ships only its 48dp master, so a 24dp stroke comes out thin; this is
  for an icon that has to hold up over a picture.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLButtonAttributes } from "svelte/elements";
  import { tooltip } from "./tooltip-state.svelte";

  type Name = { title: string; "aria-label"?: string } | { title?: string; "aria-label": string };

  type Props = Name &
    Omit<HTMLButtonAttributes, "children" | "class" | "title" | "aria-label"> & {
      variant?: "standard" | "filled" | "tonal" | "filledTonal" | "outlined";
      size?: "xsmall" | "small" | "medium" | "large" | "xlarge";
      width?: "narrow" | "default" | "wide";
      shape?: "round" | "square";
      /** Makes this a toggle button and sets its state. */
      selected?: boolean;
      /** Standard style: take the surrounding text colour instead of on-surface-variant. */
      inherit?: boolean;
      /** A 40dp icon in this size's container. */
      bold?: boolean;
      disabled?: boolean;
      class?: string;
      children: Snippet;
    };

  let {
    variant = "standard",
    size = "small",
    width = "default",
    shape = "round",
    selected,
    inherit = false,
    bold = false,
    disabled = false,
    type = "button",
    title,
    "aria-label": ariaLabel,
    class: className = "",
    children,
    ...rest
  }: Props = $props();

  // `filledTonal` is the earlier name of the tonal style.
  const style = $derived(variant === "filledTonal" ? "tonal" : variant);
</script>

<button
  {...rest}
  class="icon-btn icon-btn-{style} icon-btn-{size} icon-btn-{width} state-layer touch-target {className}"
  class:icon-btn-square={shape === "square"}
  class:icon-btn-toggle={selected !== undefined}
  class:icon-btn-selected={selected === true}
  class:icon-btn-inherit={inherit}
  class:icon-btn-bold={bold}
  {type}
  {disabled}
  aria-label={ariaLabel ?? title}
  aria-pressed={selected}
  {@attach tooltip(() => title)}
>
  {@render children()}
</button>

<style>
  .icon-btn {
    /* Size: md.comp.icon-button.small.* */
    --_height: var(--md-comp-icon-button-small-container-height);
    --_icon-size: var(--md-comp-icon-button-small-icon-size);
    --_space: var(--md-comp-icon-button-small-default-leading-space);
    --_outline-width: var(--md-comp-icon-button-small-outlined-outline-width);
    --_shape-square: var(--md-comp-icon-button-small-container-shape-square);
    --_shape-pressed: var(--md-comp-icon-button-small-pressed-container-shape);
    --_shape-selected-round: var(--md-comp-icon-button-small-selected-container-shape-round);
    /* md.sys.shape.corner.full, as a length this height can morph from */
    --_shape-round: calc(var(--_height) / 2);
    --_shape: var(--_shape-round);
    --_shape-selected: var(--_shape-selected-round);
    /* Colour: the standard style */
    --_container: transparent;
    --_icon: var(--md-sys-color-on-surface-variant);
    --_outline: transparent;

    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    box-sizing: border-box;
    inline-size: calc(var(--_icon-size) + 2 * var(--_space));
    block-size: var(--_height);
    margin: 0;
    padding: 0;
    border: var(--_outline-width) solid var(--_outline);
    border-radius: var(--_shape);
    background-color: var(--_container);
    color: var(--_icon);
    cursor: pointer;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
    transition:
      border-radius var(--app-motion-spring-fast-spatial),
      background-color var(--app-motion-spring-fast-effects),
      border-color var(--app-motion-spring-fast-effects),
      color var(--app-motion-spring-fast-effects);
  }
  /* The state layer covers the outline too. */
  .icon-btn::after {
    inset: calc(-1 * var(--_outline-width));
  }
  .icon-btn :global(.material-symbols-rounded) {
    width: var(--_icon-size);
    height: var(--_icon-size);
    font-size: var(--_icon-size);
  }
  .icon-btn-square {
    --_shape: var(--_shape-square);
    --_shape-selected: var(--_shape-round);
  }

  /* Sizes */
  .icon-btn-xsmall {
    --_height: var(--md-comp-icon-button-xsmall-container-height);
    --_icon-size: var(--md-comp-icon-button-xsmall-icon-size);
    --_space: var(--md-comp-icon-button-xsmall-default-leading-space);
    --_outline-width: var(--md-comp-icon-button-xsmall-outlined-outline-width);
    --_shape-square: var(--md-comp-icon-button-xsmall-container-shape-square);
    --_shape-pressed: var(--md-comp-icon-button-xsmall-pressed-container-shape);
    --_shape-selected-round: var(--md-comp-icon-button-xsmall-selected-container-shape-round);
  }
  .icon-btn-medium {
    --_height: var(--md-comp-icon-button-medium-container-height);
    --_icon-size: var(--md-comp-icon-button-medium-icon-size);
    --_space: var(--md-comp-icon-button-medium-default-leading-space);
    --_outline-width: var(--md-comp-icon-button-medium-outlined-outline-width);
    --_shape-square: var(--md-comp-icon-button-medium-container-shape-square);
    --_shape-pressed: var(--md-comp-icon-button-medium-pressed-container-shape);
    --_shape-selected-round: var(--md-comp-icon-button-medium-selected-container-shape-round);
  }
  .icon-btn-large {
    --_height: var(--md-comp-icon-button-large-container-height);
    --_icon-size: var(--md-comp-icon-button-large-icon-size);
    --_space: var(--md-comp-icon-button-large-default-leading-space);
    --_outline-width: var(--md-comp-icon-button-large-outlined-outline-width);
    --_shape-square: var(--md-comp-icon-button-large-container-shape-square);
    --_shape-pressed: var(--md-comp-icon-button-large-pressed-container-shape);
    --_shape-selected-round: var(--md-comp-icon-button-large-selected-container-shape-round);
  }
  .icon-btn-xlarge {
    --_height: var(--md-comp-icon-button-xlarge-container-height);
    --_icon-size: var(--md-comp-icon-button-xlarge-icon-size);
    --_space: var(--md-comp-icon-button-xlarge-default-leading-space);
    --_outline-width: var(--md-comp-icon-button-xlarge-outlined-outline-width);
    --_shape-square: var(--md-comp-icon-button-xlarge-container-shape-square);
    --_shape-pressed: var(--md-comp-icon-button-xlarge-pressed-container-shape);
    --_shape-selected-round: var(--md-comp-icon-button-xlarge-selected-container-shape-round);
  }

  /* Widths */
  .icon-btn-xsmall.icon-btn-narrow {
    --_space: var(--md-comp-icon-button-xsmall-narrow-leading-space);
  }
  .icon-btn-xsmall.icon-btn-wide {
    --_space: var(--md-comp-icon-button-xsmall-wide-leading-space);
  }
  .icon-btn-small.icon-btn-narrow {
    --_space: var(--md-comp-icon-button-small-narrow-leading-space);
  }
  .icon-btn-small.icon-btn-wide {
    --_space: var(--md-comp-icon-button-small-wide-leading-space);
  }
  .icon-btn-medium.icon-btn-narrow {
    --_space: var(--md-comp-icon-button-medium-narrow-leading-space);
  }
  .icon-btn-medium.icon-btn-wide {
    --_space: var(--md-comp-icon-button-medium-wide-leading-space);
  }
  .icon-btn-large.icon-btn-narrow {
    --_space: var(--md-comp-icon-button-large-narrow-leading-space);
  }
  .icon-btn-large.icon-btn-wide {
    --_space: var(--md-comp-icon-button-large-wide-leading-space);
  }
  .icon-btn-xlarge.icon-btn-narrow {
    --_space: var(--md-comp-icon-button-xlarge-narrow-leading-space);
  }
  .icon-btn-xlarge.icon-btn-wide {
    --_space: var(--md-comp-icon-button-xlarge-wide-leading-space);
  }

  .icon-btn-bold {
    --_icon-size: var(--md-comp-icon-button-xlarge-icon-size);
    --_space: max(0px, calc((var(--_height) - var(--_icon-size)) / 2));
  }

  /* Colour styles: default button, then toggle unselected, then toggle selected */
  .icon-btn-filled {
    --_container: var(--md-sys-color-primary);
    --_icon: var(--md-sys-color-on-primary);
  }
  .icon-btn-filled.icon-btn-toggle {
    --_container: var(--md-sys-color-surface-container);
    --_icon: var(--md-sys-color-on-surface-variant);
  }
  .icon-btn-filled.icon-btn-selected {
    --_container: var(--md-sys-color-primary);
    --_icon: var(--md-sys-color-on-primary);
  }
  .icon-btn-tonal {
    --_container: var(--md-sys-color-secondary-container);
    --_icon: var(--md-sys-color-on-secondary-container);
  }
  .icon-btn-tonal.icon-btn-selected {
    --_container: var(--md-sys-color-secondary);
    --_icon: var(--md-sys-color-on-secondary);
  }
  .icon-btn-outlined {
    --_outline: var(--md-sys-color-outline-variant);
  }
  .icon-btn-outlined.icon-btn-selected {
    --_container: var(--md-sys-color-inverse-surface);
    --_icon: var(--md-sys-color-inverse-on-surface);
    --_outline: transparent;
  }
  .icon-btn-standard.icon-btn-selected {
    --_icon: var(--md-sys-color-primary);
  }
  .icon-btn-standard.icon-btn-inherit:not(.icon-btn-selected) {
    --_icon: currentColor;
  }

  /* States */
  .icon-btn-selected {
    --_shape: var(--_shape-selected);
    --app-icon-fill: 1;
  }
  .icon-btn:active:not(:disabled) {
    border-radius: var(--_shape-pressed);
  }
  .icon-btn:disabled {
    --_icon: color-mix(
      in srgb,
      var(--md-sys-color-on-surface)
        calc(var(--md-comp-icon-button-filled-disabled-icon-opacity) * 100%),
      transparent
    );
    cursor: not-allowed;
    pointer-events: none;
  }
  .icon-btn-filled:disabled,
  .icon-btn-tonal:disabled,
  .icon-btn-outlined.icon-btn-selected:disabled {
    --_container: color-mix(
      in srgb,
      var(--md-sys-color-on-surface)
        calc(var(--md-comp-icon-button-filled-disabled-container-opacity) * 100%),
      transparent
    );
  }

  /* Reduced motion: the shape changes with the state but does not animate. */
  @media (prefers-reduced-motion: reduce) {
    .icon-btn {
      transition:
        background-color var(--app-motion-spring-fast-effects),
        border-color var(--app-motion-spring-fast-effects),
        color var(--app-motion-spring-fast-effects);
    }
    .icon-btn:active:not(:disabled) {
      border-radius: var(--_shape);
    }
  }
</style>
