<!--
  Material 3 Expressive button (Components/Buttons.txt, Specs).

  Colour styles: elevated, filled, tonal, outlined, text — token sets
  "Button - Color - *". `error` is the app's destructive treatment: the filled
  style on the error roles, which the page allows ("other color roles can be
  used as long as the container and text have a 3:1 contrast ratio").
  Sizes: token sets "Button - Size - *" (container height, padding, icon size,
  label type style, square and pressed shapes). Extra small and small keep a
  48dp target around the smaller container.
  Pressed: the container morphs toward the size's pressed shape on the fast
  spatial spring. Disabled: on-surface at 10% behind content at 38%, for
  every style.

  `inherit` is for a text or outlined button inside a coloured container (a
  chat bubble, a banner): the label takes the colour of the text around it,
  which the container already pairs with its own colour, instead of primary.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLButtonAttributes } from "svelte/elements";

  interface Props extends Omit<HTMLButtonAttributes, "children" | "class"> {
    variant?: "filled" | "tonal" | "outlined" | "error" | "elevated" | "text";
    size?: "xsmall" | "small" | "medium" | "large" | "xlarge";
    shape?: "round" | "square";
    disabled?: boolean;
    /** Fill the width of the container. */
    full?: boolean;
    /** Text and outlined styles: take the surrounding text colour instead of the scheme's. */
    inherit?: boolean;
    class?: string;
    children: Snippet;
  }

  let {
    variant = "filled",
    size = "small",
    shape = "round",
    disabled = false,
    full = false,
    inherit = false,
    type = "button",
    class: className = "",
    children,
    ...rest
  }: Props = $props();
</script>

<button
  {...rest}
  class="btn btn-{variant} btn-{size} state-layer touch-target {className}"
  class:btn-square={shape === "square"}
  class:btn-full={full}
  class:btn-inherit={inherit}
  {type}
  {disabled}
>
  <span class="btn-content">{@render children()}</span>
</button>

<style>
  .btn {
    /* Size: md.comp.button.small.* */
    --_height: var(--md-comp-button-small-container-height);
    --_padding: var(--md-comp-button-small-leading-space);
    --_gap: var(--md-comp-button-small-icon-label-space);
    --_icon-size: var(--md-comp-button-small-icon-size);
    --_outline-width: var(--md-comp-button-small-outlined-outline-width);
    --_shape-square: var(--md-comp-button-small-container-shape-square);
    --_shape-pressed: var(--md-comp-button-small-pressed-container-shape);
    --_type: var(--md-sys-typescale-label-large);
    --_tracking: var(--md-sys-typescale-label-large-tracking);
    /* md.sys.shape.corner.full, as a length this height can morph from */
    --_shape-round: calc(var(--_height) / 2);
    --_shape: var(--_shape-round);
    /* Colour: set per style below */
    --_container: transparent;
    --_label: var(--md-sys-color-primary);
    --_outline: transparent;
    --_shadow: var(--app-shadow-level0);
    --_shadow-hover: var(--app-shadow-level0);

    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    min-block-size: var(--_height);
    padding-block: 0;
    padding-inline: calc(var(--_padding) - var(--_outline-width));
    border: var(--_outline-width) solid var(--_outline);
    border-radius: var(--_shape);
    background-color: var(--_container);
    color: var(--_label);
    box-shadow: var(--_shadow);
    font: var(--_type);
    letter-spacing: var(--_tracking);
    cursor: pointer;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
    transition:
      border-radius var(--app-motion-spring-fast-spatial),
      box-shadow var(--app-motion-spring-fast-effects),
      background-color var(--app-motion-spring-fast-effects),
      color var(--app-motion-spring-fast-effects);
  }
  /* The state layer covers the outline too. */
  .btn::after {
    inset: calc(-1 * var(--_outline-width));
  }
  .btn-content {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--_gap);
  }
  .btn-content :global(.material-symbols-rounded) {
    width: var(--_icon-size);
    height: var(--_icon-size);
    font-size: var(--_icon-size);
  }
  .btn-square {
    --_shape: var(--_shape-square);
  }
  .btn-full {
    inline-size: 100%;
  }

  /* Sizes */
  .btn-xsmall {
    --_height: var(--md-comp-button-xsmall-container-height);
    --_padding: var(--md-comp-button-xsmall-leading-space);
    --_gap: var(--md-comp-button-xsmall-icon-label-space);
    --_icon-size: var(--md-comp-button-xsmall-icon-size);
    --_outline-width: var(--md-comp-button-xsmall-outlined-outline-width);
    --_shape-square: var(--md-comp-button-xsmall-container-shape-square);
    --_shape-pressed: var(--md-comp-button-xsmall-pressed-container-shape);
  }
  .btn-medium {
    --_height: var(--md-comp-button-medium-container-height);
    --_padding: var(--md-comp-button-medium-leading-space);
    --_gap: var(--md-comp-button-medium-icon-label-space);
    --_icon-size: var(--md-comp-button-medium-icon-size);
    --_outline-width: var(--md-comp-button-medium-outlined-outline-width);
    --_shape-square: var(--md-comp-button-medium-container-shape-square);
    --_shape-pressed: var(--md-comp-button-medium-pressed-container-shape);
    --_type: var(--md-sys-typescale-title-medium);
    --_tracking: var(--md-sys-typescale-title-medium-tracking);
  }
  .btn-large {
    --_height: var(--md-comp-button-large-container-height);
    --_padding: var(--md-comp-button-large-leading-space);
    --_gap: var(--md-comp-button-large-icon-label-space);
    --_icon-size: var(--md-comp-button-large-icon-size);
    --_outline-width: var(--md-comp-button-large-outlined-outline-width);
    --_shape-square: var(--md-comp-button-large-container-shape-square);
    --_shape-pressed: var(--md-comp-button-large-pressed-container-shape);
    --_type: var(--md-sys-typescale-headline-small);
    --_tracking: var(--md-sys-typescale-headline-small-tracking);
  }
  .btn-xlarge {
    --_height: var(--md-comp-button-xlarge-container-height);
    --_padding: var(--md-comp-button-xlarge-leading-space);
    --_gap: var(--md-comp-button-xlarge-icon-label-space);
    --_icon-size: var(--md-comp-button-xlarge-icon-size);
    --_outline-width: var(--md-comp-button-xlarge-outlined-outline-width);
    --_shape-square: var(--md-comp-button-xlarge-container-shape-square);
    --_shape-pressed: var(--md-comp-button-xlarge-pressed-container-shape);
    --_type: var(--md-sys-typescale-headline-large);
    --_tracking: var(--md-sys-typescale-headline-large-tracking);
  }

  /* Colour styles */
  .btn-filled {
    --_container: var(--md-sys-color-primary);
    --_label: var(--md-sys-color-on-primary);
    --_shadow-hover: var(--app-shadow-level1);
  }
  .btn-tonal {
    --_container: var(--md-sys-color-secondary-container);
    --_label: var(--md-sys-color-on-secondary-container);
    --_shadow-hover: var(--app-shadow-level1);
  }
  .btn-elevated {
    --_container: var(--md-sys-color-surface-container-low);
    --_label: var(--md-sys-color-primary);
    --_shadow: var(--app-shadow-level1);
    --_shadow-hover: var(--app-shadow-level2);
  }
  .btn-outlined {
    --_label: var(--md-sys-color-on-surface-variant);
    --_outline: var(--md-sys-color-outline-variant);
  }
  .btn-text {
    --_label: var(--md-sys-color-primary);
  }
  .btn-error {
    --_container: var(--md-sys-color-error);
    --_label: var(--md-sys-color-on-error);
    --_shadow-hover: var(--app-shadow-level1);
  }
  .btn-inherit.btn-text,
  .btn-inherit.btn-outlined {
    --_label: currentColor;
  }
  .btn-inherit.btn-outlined {
    --_outline: currentColor;
  }

  /* States */
  @media (hover: hover) {
    .btn:hover:not(:disabled) {
      box-shadow: var(--_shadow-hover);
    }
  }
  .btn:active:not(:disabled) {
    border-radius: var(--_shape-pressed);
    box-shadow: var(--_shadow);
  }
  .btn:disabled {
    --_container: color-mix(
      in srgb,
      var(--md-sys-color-on-surface)
        calc(var(--md-comp-button-filled-disabled-container-opacity) * 100%),
      transparent
    );
    --_label: color-mix(
      in srgb,
      var(--md-sys-color-on-surface)
        calc(var(--md-comp-button-filled-disabled-label-text-opacity) * 100%),
      transparent
    );
    --_shadow: var(--app-shadow-level0);
    cursor: not-allowed;
    pointer-events: none;
  }
  .btn:disabled:not(.btn-outlined) {
    --_outline: transparent;
  }

  /* Reduced motion: the shape does not morph. */
  @media (prefers-reduced-motion: reduce) {
    .btn:active:not(:disabled) {
      border-radius: var(--_shape);
    }
  }
</style>
