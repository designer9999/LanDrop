<!--
  The plain tooltip on screen (Components/Tooltips.txt, token set
  "Tooltip - Plain"): inverse surface, extra-small corners, body-small text,
  24dp tall with 8dp padding. Mounted once into <body> by tooltip-state.svelte.ts;
  attach tooltips with `tooltip()` from that module.
-->
<script lang="ts">
  import { tick } from "svelte";
  import { appValues } from "../design/tokens";
  import { placeTooltip } from "./tooltip-position";
  import { TOOLTIP_ID, tooltipState } from "./tooltip-state.svelte";

  let bubble: HTMLDivElement | undefined = $state();
  let position = $state<{ left: number; top: number } | null>(null);

  const request = $derived(tooltipState.current);
  const redundant = $derived(request?.node.getAttribute("aria-label") === request?.text);

  // Extra information belongs to the triggering control. Avoid repeating its name.
  $effect(() => {
    if (!request || redundant) return;
    const node = request.node;
    const previous = node.getAttribute("aria-describedby");
    node.setAttribute("aria-describedby", [previous, TOOLTIP_ID].filter(Boolean).join(" "));
    return () => {
      if (previous) node.setAttribute("aria-describedby", previous);
      else node.removeAttribute("aria-describedby");
    };
  });

  $effect(() => {
    const current = request;
    position = null;
    if (!current) return;
    // Measure after the text has rendered, then keep the bubble in the window.
    void tick().then(() => {
      if (!bubble || tooltipState.current !== current) return;
      position = placeTooltip(
        current.target,
        { width: bubble.offsetWidth, height: bubble.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        appValues["tooltip-gap"].dp,
        appValues["window-inset"].dp,
      );
    });
  });
</script>

<svelte:window
  onscrollcapture={() => (tooltipState.current = null)}
  onresize={() => (tooltipState.current = null)}
/>

<!-- Present from the start, so a screen reader meets an existing element. -->
<div class="tooltip-layer" data-floating-layer>
  {#if request}
    <div
      bind:this={bubble}
      id={TOOLTIP_ID}
      class="tooltip"
      class:tooltip-placed={position !== null}
      role="tooltip"
      aria-hidden={redundant}
      style:left="{position?.left ?? 0}px"
      style:top="{position?.top ?? 0}px"
    >
      {request.text}
    </div>
  {/if}
</div>

<style>
  .tooltip-layer {
    position: fixed;
    inset: 0;
    z-index: var(--app-layer-tooltip);
    pointer-events: none;
  }
  .tooltip {
    position: absolute;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    min-block-size: var(--md-spec-plain-tooltip-container-height);
    max-inline-size: min(var(--app-tooltip-max-width), calc(100vw - 2 * var(--app-window-inset)));
    padding-inline: var(--md-spec-plain-tooltip-padding);
    padding-block: var(--md-sys-measurement-space50);
    border-radius: var(--md-comp-plain-tooltip-container-shape);
    background-color: var(--md-sys-color-inverse-surface);
    color: var(--md-sys-color-inverse-on-surface);
    font: var(--md-sys-typescale-body-small);
    letter-spacing: var(--md-sys-typescale-body-small-tracking);
    /* Hidden until it has been measured and placed. */
    opacity: 0;
  }
  .tooltip-placed {
    opacity: 1;
    transition: opacity var(--app-motion-spring-fast-effects);
  }
</style>
