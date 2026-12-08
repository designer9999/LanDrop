<!--
  A waveform as a row of thin rounded bars, as many as fit the width it is
  given. `fit` spreads `levels` (heights from 0 to 1) over those bars; `recent`
  shows the newest levels, the newest at the end, for a recording in progress.
  The share `progress` of the bars takes the active colour.

  Colours come from `--wave-active` and `--wave-rest`; by default the bubble's
  accent, and a faint share of the text colour for the rest.
-->
<script lang="ts">
  import { barsThatFit, recentLevels, resampleBars } from "$lib/audio/waveform";
  import { appValues } from "$lib/design/tokens";

  interface Props {
    levels: readonly number[];
    mode?: "fit" | "recent";
    /** Share played, from 0 to 1. */
    progress?: number;
  }

  let { levels, mode = "fit", progress = 0 }: Props = $props();

  let width = $state(0);
  const count = $derived(
    barsThatFit(width, appValues["voice-bar-width"].dp, appValues["voice-bar-gap"].dp),
  );
  const bars = $derived(
    mode === "recent" ? recentLevels(levels, count) : resampleBars(levels, count),
  );
  const played = $derived(Math.round(Math.min(1, Math.max(0, progress)) * bars.length));
</script>

<span
  class="bars"
  class:bars-recent={mode === "recent"}
  bind:clientWidth={width}
  aria-hidden="true"
>
  {#each bars as level, index (index)}
    <span class="bar" class:bar-played={index < played} style:--level={level}></span>
  {/each}
</span>

<style>
  .bars {
    --_active: var(--wave-active, var(--bubble-accent, var(--md-sys-color-primary)));
    --_rest: var(
      --wave-rest,
      color-mix(in srgb, currentColor calc(var(--app-track-tint-opacity) * 100%), transparent)
    );
    display: flex;
    align-items: center;
    gap: var(--app-voice-bar-gap);
    inline-size: 100%;
    block-size: 100%;
    min-inline-size: 0;
    overflow: hidden;
  }
  .bars-recent {
    justify-content: flex-end;
  }
  .bar {
    flex: none;
    inline-size: var(--app-voice-bar-width);
    /* A silent bar is a dot, as tall as it is wide. */
    block-size: max(var(--app-voice-bar-width), calc(var(--level) * 100%));
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--_rest);
    transition: background-color var(--app-motion-spring-fast-effects);
  }
  .bar-played {
    background-color: var(--_active);
  }
  .bars-recent .bar {
    background-color: var(--_active);
    transition: block-size var(--app-motion-spring-fast-spatial);
  }
  @media (prefers-reduced-motion: reduce) {
    .bars-recent .bar {
      transition: none;
    }
  }
</style>
