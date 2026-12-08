<!--
  Material 3 badge (Components/Badges.txt, token set "Badges").

  Without a `value` it is the small badge: a 6dp error dot. With one it is the
  large badge: 16dp tall, on-error label-small text, at most four characters
  (larger numbers show as "999+").

  Wrap the icon it belongs to and the badge takes the documented place on the
  icon's top trailing corner; used alone it is an inline element.
-->
<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    /** A count or a short label. Leave undefined for the small dot. */
    value?: number | string;
    /** Largest number shown in full. */
    max?: number;
    /**
     * What the badge means, for assistive technology, for example "3 unread
     * messages". Without it the badge is hidden from it and the control it
     * decorates should say the same in its own name.
     */
    "aria-label"?: string;
    /** The icon the badge is anchored to. */
    children?: Snippet;
  }

  let { value, max = 999, "aria-label": ariaLabel, children }: Props = $props();

  const text = $derived(
    typeof value === "number" && value > max ? `${max}+` : value === undefined ? "" : String(value),
  );
</script>

{#snippet badge()}
  <span
    class="badge"
    class:badge-large={value !== undefined}
    class:badge-anchored={!!children}
    role={ariaLabel ? "img" : undefined}
    aria-label={ariaLabel}
    aria-hidden={ariaLabel ? undefined : "true"}
  >
    {text}
  </span>
{/snippet}

{#if children}
  <span class="badge-anchor">
    {@render children()}
    {@render badge()}
  </span>
{:else}
  {@render badge()}
{/if}

<style>
  .badge-anchor {
    position: relative;
    display: inline-flex;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    box-sizing: border-box;
    inline-size: var(--md-comp-badge-size);
    block-size: var(--md-comp-badge-size);
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--md-sys-color-error);
    color: var(--md-sys-color-on-error);
    pointer-events: none;
  }
  .badge-large {
    inline-size: auto;
    min-inline-size: var(--md-comp-badge-large-size);
    max-inline-size: var(--md-spec-badge-large-max-width);
    block-size: var(--md-comp-badge-large-size);
    padding-inline: var(--md-spec-badge-large-padding);
    font: var(--md-sys-typescale-label-small);
    letter-spacing: var(--md-sys-typescale-label-small-tracking);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  /* Placement is measured from the icon's top trailing corner to the badge's
     bottom leading corner. */
  .badge-anchored {
    position: absolute;
    inset-block-start: calc(var(--md-spec-badge-small-offset) - var(--md-comp-badge-size));
    inset-inline-start: calc(100% - var(--md-spec-badge-small-offset));
  }
  .badge-anchored.badge-large {
    inset-block-start: calc(
      var(--md-spec-badge-large-offset-block) - var(--md-comp-badge-large-size)
    );
    inset-inline-start: calc(100% - var(--md-spec-badge-large-offset-inline));
  }
</style>
