<!--
  Material 3 Expressive slider, standard variant, XS size
  (Components/Sliders.txt, token sets "Slider" and "Slider - Size - Xsmall").

  16dp tracks with 8dp outer corners and 2dp corners beside the handle; a
  4×44dp handle with 6dp of space on each side that narrows to 2dp while
  focused or pressed; a 4dp stop indicator at the end of the inactive track,
  and one per step with `stops`. Active track and handle are primary, the
  inactive track secondary-container. Disabled: on-surface at 38% (active
  track, handle) and 12% (inactive track). The target is 48dp tall.

  Arrow keys move by one step, Page Up / Page Down by ten, Home and End to
  the ends.
-->
<script lang="ts">
  import { tokenDp } from "../design/tokens";

  interface Props {
    min?: number;
    max?: number;
    step?: number;
    value?: number;
    disabled?: boolean;
    /** Show a stop indicator at every step. Use only with few steps. */
    stops?: boolean;
    "aria-label"?: string;
    "aria-labelledby"?: string;
    /** What a screen reader says for the value, when the number alone is not enough. */
    "aria-valuetext"?: string;
    /** While the value changes. */
    oninput?: (value: number) => void;
    /** When a drag ends or a key changed the value. */
    onchange?: (value: number) => void;
  }

  let {
    min = 0,
    max = 100,
    step = 1,
    value = $bindable(50),
    disabled = false,
    stops = false,
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledby,
    "aria-valuetext": ariaValuetext,
    oninput,
    onchange,
  }: Props = $props();

  /** Above this many stops the indicators would run together. */
  const MAX_STOPS = 50;
  // The stylesheet's geometry, for the pointer and for hiding covered stops.
  /** The handle with the space on both sides: the gap between the tracks. */
  const HANDLE_ZONE =
    tokenDp("md.comp.slider.handle.width") +
    2 * tokenDp("md.comp.slider.active.handle.leading-space");
  const STOP_SIZE = tokenDp("md.comp.slider.stop-indicator.size");
  /** From either end of the slider to the centre of the stop nearest to it. */
  const STOP_INSET = tokenDp("md.comp.slider.stop-indicator.trailing-space") + STOP_SIZE / 2;

  let root: HTMLDivElement | undefined = $state();
  let width = $state(0);
  let pressed = $state(false);
  let valueAtPress = 0;

  const fraction = $derived(max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0);
  /** The handle's centre, in px from the start of the slider. */
  const handleX = $derived(HANDLE_ZONE / 2 + (width - HANDLE_ZONE) * fraction);
  const stopMarks = $derived.by(() => {
    const count = step > 0 ? Math.round((max - min) / step) : 0;
    // Without `stops`, the standard slider still marks the end of its track.
    const fractions =
      stops && count >= 1 && count <= MAX_STOPS
        ? Array.from({ length: count + 1 }, (_, index) => index / count)
        : [1];
    return fractions.map((at) => {
      const x = STOP_INSET + (width - 2 * STOP_INSET) * at;
      return {
        at,
        active: x < handleX,
        // A stop under the handle's zone would show in the gap between the tracks.
        covered: Math.abs(x - handleX) < (HANDLE_ZONE + STOP_SIZE) / 2,
      };
    });
  });

  function clampValue(raw: number): number {
    const stepped = Math.round((raw - min) / step) * step + min;
    // Rounding to the step's own precision keeps 0.1 + 0.2 from showing.
    const decimals = (String(step).split(".")[1] ?? "").length;
    return Math.max(min, Math.min(max, Number(stepped.toFixed(decimals))));
  }

  function setValue(next: number) {
    if (next === value) return;
    value = next;
    oninput?.(next);
  }

  function updateFromPointer(event: PointerEvent) {
    if (!root) return;
    const rect = root.getBoundingClientRect();
    // The handle's centre travels between the two ends less half its own zone.
    const span = rect.width - HANDLE_ZONE;
    const ratio = span > 0 ? (event.clientX - rect.left - HANDLE_ZONE / 2) / span : 0;
    setValue(clampValue(min + Math.max(0, Math.min(1, ratio)) * (max - min)));
  }

  function onPointerDown(event: PointerEvent) {
    if (disabled || (event.button !== 0 && event.pointerType === "mouse")) return;
    event.preventDefault();
    root?.focus();
    pressed = true;
    valueAtPress = value;
    updateFromPointer(event);
    window.addEventListener("pointermove", updateFromPointer);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
  }

  function onPointerUp() {
    window.removeEventListener("pointermove", updateFromPointer);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerUp);
    if (!pressed) return;
    pressed = false;
    if (value !== valueAtPress) onchange?.(value);
  }

  // A slider removed in the middle of a drag must not leave its listeners on the window.
  $effect(() => onPointerUp);

  function onKeydown(event: KeyboardEvent) {
    if (disabled) return;
    const page = step * 10;
    let next: number;
    if (event.key === "ArrowRight" || event.key === "ArrowUp") next = value + step;
    else if (event.key === "ArrowLeft" || event.key === "ArrowDown") next = value - step;
    else if (event.key === "PageUp") next = value + page;
    else if (event.key === "PageDown") next = value - page;
    else if (event.key === "Home") next = min;
    else if (event.key === "End") next = max;
    else return;
    event.preventDefault();
    const before = value;
    setValue(clampValue(next));
    if (value !== before) onchange?.(value);
  }
</script>

<div
  bind:this={root}
  bind:clientWidth={width}
  class="slider"
  class:slider-pressed={pressed}
  class:slider-disabled={disabled}
  style:--_fraction={fraction}
  onpointerdown={onPointerDown}
  onkeydown={onKeydown}
  role="slider"
  tabindex={disabled ? -1 : 0}
  aria-label={ariaLabel}
  aria-labelledby={ariaLabelledby}
  aria-orientation="horizontal"
  aria-valuemin={min}
  aria-valuemax={max}
  aria-valuenow={value}
  aria-valuetext={ariaValuetext}
  aria-disabled={disabled || undefined}
>
  <div class="slider-track slider-track-active"></div>
  <div class="slider-handle-zone"><div class="slider-handle"></div></div>
  <div class="slider-track slider-track-inactive"></div>
  {#each stopMarks as stop (stop.at)}
    <div
      class="slider-stop"
      class:slider-stop-active={stop.active}
      class:slider-stop-covered={stop.covered}
      style:--_stop={stop.at}
    ></div>
  {/each}
</div>

<style>
  .slider {
    --_active: var(--md-sys-color-primary);
    --_inactive: var(--md-sys-color-secondary-container);
    --_handle: var(--md-sys-color-primary);
    --_handle-width: var(--md-comp-slider-handle-width);
    --_stop-active: var(--md-sys-color-on-primary);
    --_stop-inactive: var(--md-sys-color-on-secondary-container);
    --_track-height: var(--md-comp-slider-active-track-height);
    --_handle-space: var(--md-comp-slider-active-handle-leading-space);
    /* The handle with the space on both sides: the gap between the tracks. */
    --_zone: calc(var(--md-comp-slider-handle-width) + 2 * var(--_handle-space));
    /* What the two tracks share once the handle's zone is taken out. */
    --_tracks: calc(100% - var(--_zone));
    /* A stop's centre: from one stop's inset inside the start to the same at the end. */
    --_stop-inset: calc(
      var(--md-comp-slider-stop-indicator-trailing-space) +
        var(--md-comp-slider-stop-indicator-size) / 2
    );

    position: relative;
    display: flex;
    align-items: center;
    block-size: var(--md-comp-slider-handle-height);
    cursor: pointer;
    touch-action: none; /* a horizontal drag moves the handle, not the page */
    user-select: none;
    -webkit-tap-highlight-color: transparent;
  }
  /* The handle carries the focus indicator. */
  .slider:focus-visible {
    outline: none;
  }
  .slider:focus-visible .slider-handle {
    outline: var(--md-sys-state-focus-indicator-thickness) solid var(--md-sys-color-secondary);
    outline-offset: var(--md-sys-state-focus-indicator-outer-offset);
  }
  /* A 48dp target around the 44dp handle. */
  .slider::before {
    content: "";
    position: absolute;
    inset-inline: 0;
    inset-block: min(0px, calc((100% - var(--md-spec-target-size)) / 2));
  }

  .slider-track {
    block-size: var(--_track-height);
    flex-shrink: 0;
  }
  .slider-track-active {
    inline-size: calc(var(--_tracks) * var(--_fraction));
    border-start-start-radius: var(--md-comp-slider-xsmall-active-track-shape-leading);
    border-end-start-radius: var(--md-comp-slider-xsmall-active-track-shape-leading);
    border-start-end-radius: var(--md-sys-measurement-space25);
    border-end-end-radius: var(--md-sys-measurement-space25);
    background-color: var(--_active);
  }
  .slider-track-inactive {
    flex: 1;
    border-start-start-radius: var(--md-sys-measurement-space25);
    border-end-start-radius: var(--md-sys-measurement-space25);
    border-start-end-radius: var(--md-comp-slider-xsmall-inactive-track-shape-trailing);
    border-end-end-radius: var(--md-comp-slider-xsmall-inactive-track-shape-trailing);
    background-color: var(--_inactive);
  }

  .slider-handle-zone {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    inline-size: var(--_zone);
    block-size: 100%;
  }
  .slider-handle {
    inline-size: var(--_handle-width);
    block-size: var(--md-comp-slider-handle-height);
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--_handle);
    transition: inline-size var(--app-motion-spring-fast-spatial);
  }

  .slider-stop {
    position: absolute;
    inset-block-start: 50%;
    inset-inline-start: calc(var(--_stop-inset) + (100% - 2 * var(--_stop-inset)) * var(--_stop));
    inline-size: var(--md-comp-slider-stop-indicator-size);
    block-size: var(--md-comp-slider-stop-indicator-size);
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--_stop-inactive);
    translate: -50% -50%;
    pointer-events: none;
  }
  .slider-stop-active {
    background-color: var(--_stop-active);
  }
  .slider-stop-covered {
    visibility: hidden;
  }

  /* States */
  .slider:focus-visible,
  .slider-pressed {
    --_handle-width: var(--md-comp-slider-pressed-handle-width);
  }
  .slider-disabled {
    --_active: color-mix(
      in srgb,
      var(--md-sys-color-on-surface)
        calc(var(--md-comp-slider-disabled-active-track-opacity) * 100%),
      transparent
    );
    --_inactive: color-mix(
      in srgb,
      var(--md-sys-color-on-surface)
        calc(var(--md-comp-slider-disabled-inactive-track-opacity) * 100%),
      transparent
    );
    --_handle: color-mix(
      in srgb,
      var(--md-sys-color-on-surface) calc(var(--md-comp-slider-disabled-handle-opacity) * 100%),
      transparent
    );
    --_handle-width: var(--md-comp-slider-disabled-handle-width);
    --_stop-active: var(--md-sys-color-inverse-on-surface);
    --_stop-inactive: var(--md-sys-color-on-surface);
    cursor: not-allowed;
  }

  @media (prefers-reduced-motion: reduce) {
    .slider-handle {
      transition: none;
    }
  }
</style>
