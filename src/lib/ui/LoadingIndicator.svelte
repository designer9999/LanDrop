<!--
  Material 3 Expressive loading indicator (Components/Loading-Indicator.txt,
  token set "Loading indicator"): for a short wait of unknown length, between
  200ms and 5s. For longer or measurable work use ProgressIndicator.

  A 38dp active indicator in a 48dp box, morphing through seven shapes while
  it turns. Primary on a surface; with `contained` it sits in a
  primary-container circle and turns on-primary-container, for use over other
  content. `size` scales both together, within the 24–240dp the page allows.

  With reduced motion the shape holds still and pulses.
-->
<script lang="ts">
  import { appMotion, duration, easingCss, specValues, tokenDp } from "../design/tokens";
  import { LOADING_SHAPES, LOADING_TURN } from "./loading-shapes";

  interface Props {
    /** Size of the whole indicator in px. Default 48. */
    size?: number;
    /** Draw the container, for use over other content. */
    contained?: boolean;
    /** What is loading, for assistive technology. */
    "aria-label"?: string;
  }

  let { size, contained = false, "aria-label": ariaLabel = "Loading" }: Props = $props();

  /** The active indicator's share of the container, kept at every size. */
  const RATIO =
    tokenDp("md.comp.loading-indicator.active-indicator.size") /
    tokenDp("md.comp.loading-indicator.container.width");
  const STEP = appMotion["loading-step"];
  const STEP_MS = duration[STEP.duration];
  const STEP_EASING = easingCss(STEP.easing);

  const clampedSize = $derived(
    size === undefined
      ? undefined
      : Math.min(
          specValues["loading-indicator-size-max"].dp,
          Math.max(specValues["loading-indicator-size-min"].dp, size),
        ),
  );

  let shape: HTMLDivElement | undefined = $state();

  // One step at a time: from one shape to the next, a quarter turn on. Each
  // step starts where the last one ended, so the sequence has no seam.
  $effect(() => {
    if (!shape) return;
    const node = shape;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let animation: Animation | undefined;
    let index = 0;
    let stopped = false;

    const run = () => {
      if (stopped || reduced.matches) return;
      const next = index + 1;
      animation = node.animate(
        [
          {
            clipPath: LOADING_SHAPES[index % LOADING_SHAPES.length],
            rotate: `${index * LOADING_TURN}deg`,
          },
          {
            clipPath: LOADING_SHAPES[next % LOADING_SHAPES.length],
            rotate: `${next * LOADING_TURN}deg`,
          },
        ],
        { duration: STEP_MS, easing: STEP_EASING, fill: "forwards" },
      );
      animation.onfinish = () => {
        index = next;
        run();
      };
    };
    const restart = () => {
      animation?.cancel();
      run();
    };

    run();
    reduced.addEventListener("change", restart);
    return () => {
      stopped = true;
      animation?.cancel();
      reduced.removeEventListener("change", restart);
    };
  });
</script>

<div
  class="loading"
  class:loading-contained={contained}
  role="progressbar"
  aria-label={ariaLabel}
  style:--_size={clampedSize === undefined ? undefined : `${clampedSize}px`}
  style:--_ratio={RATIO}
>
  <div bind:this={shape} class="loading-shape" style:clip-path={LOADING_SHAPES[0]}></div>
</div>

<style>
  .loading {
    --_size: var(--md-comp-loading-indicator-container-width);
    --_color: var(--md-sys-color-primary);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    inline-size: var(--_size);
    block-size: var(--_size);
    border-radius: var(--md-comp-loading-indicator-container-shape);
  }
  .loading-contained {
    --_color: var(--md-sys-color-on-primary-container);
    background-color: var(--md-sys-color-primary-container);
  }
  .loading-shape {
    inline-size: calc(var(--_size) * var(--_ratio));
    aspect-ratio: 1;
    background-color: var(--_color);
  }
  @keyframes loading-pulse {
    to {
      opacity: var(--app-pulse-opacity);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .loading-shape {
      animation: loading-pulse var(--app-motion-progress-indeterminate) infinite alternate;
    }
  }
</style>
