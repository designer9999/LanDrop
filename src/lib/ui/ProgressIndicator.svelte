<!--
  Material 3 linear progress indicator (Components/Progress-Indicators.txt,
  token sets "Progress Indicator - Common" and "Progress indicator - Linear"):
  for work that takes more than about five seconds or whose progress is known.

  4dp tall and fully rounded. The active indicator is primary, the track
  secondary-container, with a 4dp gap between them. Determinate: pass `value`
  from 0 to `max`; a 4dp stop indicator marks the end of the track, and the
  first sliver of progress shows as a dot. Indeterminate (no `value`): the
  active indicator travels along the track, growing and shrinking.

  With reduced motion the indeterminate indicator fills the track and pulses.

  On a coloured container (a chat bubble, a banner) the two roles may not
  read. Set `--progress-indicator-color` (the active indicator and the stop)
  and `--progress-indicator-track-color` there, usually to the container's
  content colour and a faint share of it.
-->
<script lang="ts">
  interface Props {
    /** Progress so far. Leave undefined while the amount is unknown. */
    value?: number;
    max?: number;
    /** The process and what it affects, for example "Sending photo.jpg". */
    "aria-label"?: string;
    "aria-labelledby"?: string;
    /** What a screen reader says for the value, when a percentage is not enough. */
    "aria-valuetext"?: string;
  }

  let {
    value,
    max = 1,
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledby,
    "aria-valuetext": ariaValuetext,
  }: Props = $props();

  const determinate = $derived(value !== undefined);
  const fraction = $derived(
    value === undefined || max <= 0 ? 0 : Math.max(0, Math.min(1, value / max)),
  );
</script>

<div
  class="progress"
  class:progress-indeterminate={!determinate}
  class:progress-empty={determinate && fraction === 0}
  class:progress-full={fraction === 1}
  role="progressbar"
  aria-label={ariaLabel}
  aria-labelledby={ariaLabelledby}
  aria-valuemin={determinate ? 0 : undefined}
  aria-valuemax={determinate ? max : undefined}
  aria-valuenow={determinate ? value : undefined}
  aria-valuetext={ariaValuetext}
  style:--_fraction={fraction}
>
  {#if determinate}
    <div class="progress-active"></div>
    <div class="progress-track"><div class="progress-stop"></div></div>
  {:else}
    <div class="progress-track progress-track-before"></div>
    <div class="progress-active"></div>
    <div class="progress-track progress-track-after"></div>
  {/if}
</div>

<style>
  /* Start and end of the travelling indicator, as shares of the track. They
     are registered so that the browser can animate them as percentages. */
  @property --progress-start {
    syntax: "<percentage>";
    inherits: true;
    initial-value: 0%;
  }
  @property --progress-end {
    syntax: "<percentage>";
    inherits: true;
    initial-value: 0%;
  }

  .progress {
    --_height: var(--md-comp-progress-indicator-linear-height);
    --_gap: var(--md-comp-progress-indicator-linear-track-active-indicator-space);
    --_active: var(--progress-indicator-color, var(--md-sys-color-primary));
    --_track: var(--progress-indicator-track-color, var(--md-sys-color-secondary-container));
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--_gap);
    inline-size: 100%;
    block-size: var(--_height);
    overflow: hidden;
  }
  .progress-active {
    flex-shrink: 0;
    /* Never narrower than a dot, so the first progress is visible. */
    inline-size: max(var(--_height), calc(100% * var(--_fraction)));
    block-size: var(--md-comp-progress-indicator-linear-active-indicator-thickness);
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--_active);
    transition: inline-size var(--app-motion-spring-default-effects);
  }
  .progress-track {
    position: relative;
    flex: 1;
    min-inline-size: 0;
    block-size: var(--md-comp-progress-indicator-linear-track-thickness);
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--_track);
  }
  .progress-stop {
    position: absolute;
    inset-block: 0;
    inset-inline-end: var(--md-comp-progress-indicator-linear-stop-indicator-trailing-space);
    inline-size: var(--md-comp-progress-indicator-linear-stop-indicator-size);
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--_active);
  }
  /* Nothing done yet: the track alone. Everything done: the indicator alone. */
  .progress-empty .progress-active,
  .progress-full .progress-track {
    display: none;
  }
  .progress-full .progress-active {
    inline-size: 100%;
  }

  /* Indeterminate: three pieces laid out from the two animated positions. */
  .progress-indeterminate {
    display: block;
    animation: progress-travel var(--app-motion-progress-indeterminate) infinite;
  }
  .progress-indeterminate > * {
    position: absolute;
    inset-block: 0;
  }
  .progress-indeterminate .progress-track-before {
    inset-inline: 0 calc(100% - var(--progress-start) + var(--_gap));
  }
  .progress-indeterminate .progress-active {
    inset-inline: var(--progress-start) calc(100% - var(--progress-end));
    inline-size: auto;
    transition: none;
  }
  .progress-indeterminate .progress-track-after {
    inset-inline: calc(var(--progress-end) + var(--_gap)) 0;
  }
  /* The indicator enters short, stretches across the middle and leaves short. */
  @keyframes progress-travel {
    0% {
      --progress-start: 0%;
      --progress-end: 0%;
    }
    40% {
      --progress-start: 10%;
      --progress-end: 70%;
    }
    100% {
      --progress-start: 100%;
      --progress-end: 100%;
    }
  }
  @keyframes progress-pulse {
    to {
      opacity: var(--app-pulse-opacity);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .progress-indeterminate {
      --progress-start: 0%;
      --progress-end: 100%;
      animation: progress-pulse var(--app-motion-progress-indeterminate) infinite alternate;
    }
    .progress-active {
      transition: none;
    }
  }
</style>
