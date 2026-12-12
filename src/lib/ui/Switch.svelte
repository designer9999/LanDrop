<!--
  Material 3 switch (Components/Switch.txt, token set "Switch").

  Track 52×32dp with a 2dp outline when off. Handle 16dp off, 24dp on or with
  an icon, 28dp while pressed; level 1 elevation. A 40dp state layer sits on
  the handle; the target is 48dp tall. Off: surface-container-highest track,
  outline handle. On: primary track, on-primary handle. Hovered, focused and
  pressed handles take on-surface-variant (off) or primary-container (on).

  The token set colours the selected icon primary in every state, which would
  vanish on the primary-container handle of a hovered switch; the page's
  colour section lists "on primary container" for it. Here the icon is
  primary at rest and on-primary-container whenever the handle is
  primary-container, so it is legible in both.
-->
<script lang="ts">
  import Icon from "./Icon.svelte";

  interface Props {
    checked?: boolean;
    disabled?: boolean;
    /** Show a check in the handle when on, and with "both" a cross when off. */
    icons?: boolean | "both";
    id?: string;
    "aria-label"?: string;
    "aria-labelledby"?: string;
    "aria-describedby"?: string;
    onchange?: (checked: boolean) => void;
  }

  let {
    checked = $bindable(false),
    disabled = false,
    icons = false,
    id,
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledby,
    "aria-describedby": ariaDescribedby,
    onchange,
  }: Props = $props();

  const icon = $derived(checked ? (icons ? "check" : null) : icons === "both" ? "close" : null);

  function toggle() {
    if (disabled) return;
    // Controlled switches follow the owner's value after an asynchronous save.
    if (onchange) onchange(!checked);
    else checked = !checked;
  }
</script>

<button
  type="button"
  role="switch"
  class="switch"
  class:switch-on={checked}
  class:switch-with-icon={icon !== null}
  {id}
  aria-checked={checked}
  aria-label={ariaLabel}
  aria-labelledby={ariaLabelledby}
  aria-describedby={ariaDescribedby}
  {disabled}
  onclick={toggle}
>
  <span class="switch-track">
    <span class="switch-handle-zone">
      <span class="switch-state"></span>
      <span class="switch-handle">
        {#if icon}<Icon name={icon} />{/if}
      </span>
    </span>
  </span>
</button>

<style>
  .switch {
    --_track: var(--md-sys-color-surface-container-highest);
    --_track-outline: var(--md-sys-color-outline);
    --_handle: var(--md-sys-color-outline);
    --_handle-active: var(--md-sys-color-on-surface-variant);
    --_handle-size: var(--md-comp-switch-unselected-handle-width);
    --_icon: var(--md-sys-color-surface-container-highest);
    --_icon-active: var(--md-sys-color-surface-container-highest);
    --_state: var(--md-sys-color-on-surface);
    --_state-opacity: 0;
    --_handle-shadow: var(--app-shadow-level1);
    /* The handle's square of travel is as tall as the track. */
    --_zone: var(--md-comp-switch-track-height);
    --_travel: 0px;

    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    box-sizing: border-box;
    inline-size: var(--md-comp-switch-track-width);
    block-size: var(--md-spec-target-size);
    margin: 0;
    padding: 0;
    border: 0;
    background: transparent;
    cursor: pointer;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
  }
  /* The focus indicator follows the track, not the taller target. */
  .switch:focus-visible {
    outline: none;
  }
  .switch:focus-visible .switch-track {
    outline: var(--md-sys-state-focus-indicator-thickness) solid var(--md-sys-color-secondary);
    outline-offset: var(--md-sys-state-focus-indicator-outer-offset);
  }

  .switch-track {
    position: relative;
    box-sizing: border-box;
    inline-size: var(--md-comp-switch-track-width);
    block-size: var(--md-comp-switch-track-height);
    border: var(--md-comp-switch-track-outline-width) solid var(--_track-outline);
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--_track);
    transition:
      background-color var(--app-motion-spring-fast-effects),
      border-color var(--app-motion-spring-fast-effects);
  }
  .switch-handle-zone {
    position: absolute;
    inset-block-start: calc(-1 * var(--md-comp-switch-track-outline-width));
    inset-inline-start: calc(-1 * var(--md-comp-switch-track-outline-width));
    display: flex;
    align-items: center;
    justify-content: center;
    inline-size: var(--_zone);
    block-size: var(--_zone);
    translate: var(--_travel) 0;
    transition: translate var(--app-motion-spring-fast-spatial);
  }
  .switch-state {
    position: absolute;
    inset: calc((var(--_zone) - var(--md-comp-switch-state-layer-size)) / 2);
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--_state);
    opacity: var(--_state-opacity);
    transition: opacity var(--app-motion-spring-fast-effects);
  }
  .switch-handle {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    inline-size: var(--_handle-size);
    block-size: var(--_handle-size);
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--_handle);
    color: var(--_icon);
    box-shadow: var(--_handle-shadow);
    transition:
      inline-size var(--app-motion-spring-fast-spatial),
      block-size var(--app-motion-spring-fast-spatial),
      background-color var(--app-motion-spring-fast-effects),
      color var(--app-motion-spring-fast-effects);
  }
  .switch-handle :global(.material-symbols-rounded) {
    width: var(--md-comp-switch-selected-icon-size);
    height: var(--md-comp-switch-selected-icon-size);
    font-size: var(--md-comp-switch-selected-icon-size);
  }

  /* With an icon the off handle is as large as the on handle. */
  .switch-with-icon {
    --_handle-size: var(--md-comp-switch-with-icon-handle-width);
  }
  .switch-on {
    --_track: var(--md-sys-color-primary);
    --_track-outline: var(--md-sys-color-primary);
    --_handle: var(--md-sys-color-on-primary);
    --_handle-active: var(--md-sys-color-primary-container);
    --_handle-size: var(--md-comp-switch-selected-handle-width);
    --_icon: var(--md-sys-color-primary);
    --_icon-active: var(--md-sys-color-on-primary-container);
    --_state: var(--md-sys-color-primary);
    --_travel: calc(var(--md-comp-switch-track-width) - var(--_zone));
  }

  /* States */
  @media (hover: hover) {
    .switch:hover:not(:disabled) {
      --_handle: var(--_handle-active);
      --_icon: var(--_icon-active);
      --_state-opacity: var(--md-sys-state-hover-state-layer-opacity);
    }
  }
  .switch:focus-visible:not(:disabled) {
    --_handle: var(--_handle-active);
    --_icon: var(--_icon-active);
    --_state-opacity: var(--md-sys-state-focus-state-layer-opacity);
  }
  .switch:active:not(:disabled) {
    --_handle: var(--_handle-active);
    --_icon: var(--_icon-active);
    --_handle-size: var(--md-comp-switch-pressed-handle-width);
    --_state-opacity: var(--md-sys-state-pressed-state-layer-opacity);
  }
  .switch:disabled {
    --_disabled-track-opacity: calc(var(--md-comp-switch-disabled-track-opacity) * 100%);
    --_track: color-mix(
      in srgb,
      var(--md-sys-color-surface-container-highest) var(--_disabled-track-opacity),
      transparent
    );
    --_track-outline: color-mix(
      in srgb,
      var(--md-sys-color-on-surface) var(--_disabled-track-opacity),
      transparent
    );
    --_handle: color-mix(
      in srgb,
      var(--md-sys-color-on-surface)
        calc(var(--md-comp-switch-disabled-unselected-handle-opacity) * 100%),
      transparent
    );
    --_icon: color-mix(
      in srgb,
      var(--md-sys-color-surface-container-highest)
        calc(var(--md-comp-switch-disabled-unselected-icon-opacity) * 100%),
      transparent
    );
    --_handle-shadow: var(--app-shadow-level0);
    cursor: not-allowed;
  }
  .switch-on:disabled {
    --_track: color-mix(
      in srgb,
      var(--md-sys-color-on-surface) var(--_disabled-track-opacity),
      transparent
    );
    --_track-outline: transparent;
    --_handle: var(--md-sys-color-surface);
    --_icon: color-mix(
      in srgb,
      var(--md-sys-color-on-surface)
        calc(var(--md-comp-switch-disabled-selected-icon-opacity) * 100%),
      transparent
    );
  }

  /* Reduced motion: the handle changes place and size without travelling. */
  @media (prefers-reduced-motion: reduce) {
    .switch-handle-zone {
      transition: none;
    }
    .switch-handle {
      transition:
        background-color var(--app-motion-spring-fast-effects),
        color var(--app-motion-spring-fast-effects);
    }
  }
</style>
