<!--
  Appearance: dark or light, the translucent window backdrop, and the colour
  and style the palette is generated from. Each style choice previews its
  own primary, secondary and tertiary colours for the current colour.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import ListItem from "$lib/ui/ListItem.svelte";
  import Slider from "$lib/ui/Slider.svelte";
  import Switch from "$lib/ui/Switch.svelte";
  import TextField from "$lib/ui/TextField.svelte";
  import { tooltip } from "$lib/ui/tooltip-state.svelte";
  import SettingsBlock from "../SettingsBlock.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { swatchColumns } from "../swatch-columns";
  import { applyMica } from "$lib/platform/window";
  import { IS_MOBILE } from "$lib/platform/platform";
  import { getAppState } from "$lib/state/app-state.svelte";
  import {
    generateColorTokens,
    PRESET_COLORS,
    PRESETS,
    VARIANT_INFO,
    type SchemeVariant,
  } from "$lib/theme/m3-color";
  import { getThemeState } from "$lib/theme/theme-store.svelte";
  import { errorText } from "$lib/utils/errors";

  const app = getAppState();
  const theme = getThemeState();
  const uid = $props.id();

  // Hex field — writable $derived: follows the theme seed, but holds an
  // edit in progress until the seed changes again.
  let hexInput = $derived(theme.seedColor.replace("#", "").toUpperCase());
  const isPreset = $derived(
    PRESET_COLORS.some((color) => color.toLowerCase() === theme.seedColor.toLowerCase()),
  );

  /** Width the swatches have; unknown until measured, when the widest layout is assumed. */
  let swatchArea = $state<number>();
  const columns = $derived(swatchColumns(swatchArea ?? Number.POSITIVE_INFINITY, PRESETS.length));

  /** Each style's three accent colours for the current colour and scheme. */
  const previews = $derived(
    VARIANT_INFO.map((info) => {
      const roles = generateColorTokens(theme.seedColor, info.id, theme.isDark);
      return { ...info, colors: [roles.primary, roles.secondary, roles.tertiary] };
    }),
  );

  function onHexInput(event: Event) {
    const value = (event.target as HTMLInputElement).value
      .replace(/[^0-9a-fA-F]/g, "")
      .slice(0, 6)
      .toUpperCase();
    hexInput = value;
    if (value.length === 6) setSeedColor(`#${value}`);
  }

  function setSeedColor(color: string) {
    theme.seedColor = color;
    theme.persist();
  }

  function setVariant(variant: SchemeVariant) {
    theme.variant = variant;
    theme.persist();
  }

  function setMica(enabled: boolean) {
    theme.mica = enabled;
    applyMica(enabled).catch((error) =>
      app.logs.add("warn", `Could not change the window transparency: ${errorText(error)}`),
    );
  }

  function toggleDark(checked: boolean) {
    theme.isDark = checked;
    // The translucent backdrop exists only in the dark theme.
    if (!checked && theme.mica) setMica(false);
    theme.persist();
  }

  function toggleMica(checked: boolean) {
    if (checked && !theme.isDark) return;
    setMica(checked);
    theme.persist();
  }

  let opacityTimer: ReturnType<typeof setTimeout> | undefined;
  function onOpacityChange(value: number) {
    theme.micaOpacity = value;
    clearTimeout(opacityTimer);
    opacityTimer = setTimeout(() => {
      opacityTimer = undefined;
      theme.persist();
    }, 500);
  }
  // Leaving the page inside the debounce must not lose the last change.
  $effect(() => () => {
    if (opacityTimer === undefined) return;
    clearTimeout(opacityTimer);
    theme.persist();
  });
</script>

<SettingsSection title="Appearance" id="settings-appearance">
  <ListItem
    supportingText={theme.mica
      ? "Needed while the window is translucent"
      : "Light text on dark surfaces"}
    disabled={theme.mica}
  >
    {#snippet leading()}<Icon name="dark_mode" />{/snippet}
    Dark theme
    {#snippet trailing()}
      <Switch
        aria-label="Dark theme"
        checked={theme.isDark}
        disabled={theme.mica}
        onchange={toggleDark}
      />
    {/snippet}
  </ListItem>
  {#if !IS_MOBILE}
    <ListItem
      supportingText={theme.isDark ? "Show the desktop behind it" : "Available with the dark theme"}
      disabled={!theme.isDark}
    >
      {#snippet leading()}<Icon name="blur_on" />{/snippet}
      Translucent window
      {#snippet trailing()}
        <Switch
          aria-label="Translucent window"
          checked={theme.mica}
          disabled={!theme.isDark}
          onchange={toggleMica}
        />
      {/snippet}
    </ListItem>
    {#if theme.mica}
      <SettingsBlock label="Window opacity">
        <div class="opacity">
          <span class="type-label-medium">Clear</span>
          <div class="opacity-slider">
            <Slider
              min={0}
              max={100}
              step={1}
              aria-label="Window opacity"
              aria-valuetext="{theme.micaOpacity}%"
              bind:value={theme.micaOpacity}
              oninput={onOpacityChange}
            />
          </div>
          <span class="type-label-medium">Solid</span>
        </div>
      </SettingsBlock>
    {/if}
  {/if}

  <SettingsBlock label="Colour">
    <div bind:clientWidth={swatchArea}>
      <div
        class="swatches"
        class:swatches-folded={columns < PRESETS.length / 2}
        style:--_columns={columns}
      >
        {#each PRESETS as preset (preset.color)}
          <button
            type="button"
            class="swatch touch-target"
            style:--_color={preset.color}
            aria-label={preset.name}
            aria-pressed={theme.seedColor.toLowerCase() === preset.color.toLowerCase()}
            onclick={() => setSeedColor(preset.color)}
            {@attach tooltip(preset.name)}
          ></button>
        {/each}
      </div>
    </div>
    <div class="custom">
      <span class="custom-swatch" class:custom-swatch-chosen={!isPreset}>
        <input
          type="color"
          class="custom-input"
          value={theme.seedColor}
          aria-label="Pick a colour of your own"
          oninput={(event) => setSeedColor((event.target as HTMLInputElement).value)}
        />
      </span>
      <div class="custom-field">
        <TextField
          label="Hex code"
          mono
          value={hexInput}
          maxlength={6}
          spellcheck={false}
          autocomplete="off"
          oninput={onHexInput}
        />
      </div>
    </div>
  </SettingsBlock>

  <SettingsBlock label="Palette style">
    <div class="styles">
      {#each previews as style (style.id)}
        {@const chosen = theme.variant === style.id}
        <button
          type="button"
          class="style state-layer focus-ring-inner"
          aria-pressed={chosen}
          aria-describedby="{uid}-{style.id}"
          onclick={() => setVariant(style.id)}
        >
          <span class="style-colors" aria-hidden="true">
            {#each style.colors as color, index (index)}
              <span class="style-color" style:--_color={color}></span>
            {/each}
          </span>
          <span class="style-name type-label-large">
            {style.name}
            <span class="style-check"><Icon name="check" size={18} /></span>
          </span>
          <span id="{uid}-{style.id}" class="style-desc type-body-small">{style.desc}</span>
        </button>
      {/each}
    </div>
  </SettingsBlock>
</SettingsSection>

<style>
  .opacity {
    display: flex;
    align-items: center;
    gap: var(--md-sys-measurement-space150);
  }
  .opacity-slider {
    flex: 1;
    min-inline-size: 0;
  }

  /* Swatches: two even rows of eight, 40dp each, spread up to 16dp apart.
     Where eight in a row would make their 48dp targets overlap they fold
     into four rows of four (swatch-columns.ts) at the widest spacing, so no
     row is ragged and no target overlaps another. */
  .swatches {
    display: grid;
    grid-template-columns: repeat(var(--_columns), var(--app-swatch-size));
    justify-content: space-between;
    row-gap: var(--md-sys-measurement-space100);
    max-inline-size: calc(8 * var(--app-swatch-size) + 7 * var(--md-sys-measurement-space200));
  }
  .swatches-folded {
    justify-content: start;
    column-gap: var(--md-sys-measurement-space200);
  }
  .swatch {
    position: relative;
    inline-size: var(--app-swatch-size);
    block-size: var(--app-swatch-size);
    padding: 0;
    border: 0;
    background-color: var(--_color);
    cursor: pointer;
  }

  .custom {
    display: flex;
    align-items: center;
    gap: var(--md-sys-measurement-space200);
  }
  .custom-swatch {
    position: relative;
    display: inline-flex;
    flex-shrink: 0;
    inline-size: var(--app-swatch-size);
    block-size: var(--app-swatch-size);
  }

  /* The chosen colour is marked by its shape and a ring, not by colour. The
     swatch morphs from a circle to a rounded square on the spatial spring;
     its circle is half its side, a length the corner can morph from (never
     md.sys.shape.corner.full; see fullCornerPx in tokens.ts). The ring is
     always there, unseen until chosen: it grows out of the swatch's edge as it
     fades in on the effects spring, and its corner follows the swatch's on
     the swatch's own spring, so the two stay concentric. */
  .swatch,
  .custom-swatch {
    --_shape: calc(var(--app-swatch-size) / 2);
    --_ring-gap: var(--md-sys-measurement-space50);
    border-radius: var(--_shape);
    transition: border-radius var(--app-motion-spring-fast-spatial);
  }
  .swatch[aria-pressed="true"],
  .custom-swatch-chosen {
    --_shape: var(--md-sys-shape-corner-medium);
  }
  .swatch::after,
  .custom-swatch::after {
    content: "";
    position: absolute;
    inset: calc(-1 * var(--_ring-gap));
    border: var(--md-sys-measurement-space25) solid var(--md-sys-color-on-surface);
    border-radius: calc(var(--_shape) + var(--_ring-gap));
    opacity: 0;
    scale: var(--app-selection-mark-enter-scale);
    pointer-events: none;
    transition:
      border-radius var(--app-motion-spring-fast-spatial),
      opacity var(--app-motion-spring-fast-effects),
      scale var(--app-motion-spring-fast-effects);
  }
  .swatch[aria-pressed="true"]::after,
  .custom-swatch-chosen::after {
    opacity: 1;
    scale: 1;
  }
  .custom-input {
    inline-size: 100%;
    block-size: 100%;
    padding: 0;
    border: 0;
    border-radius: inherit;
    background: none;
    cursor: pointer;
  }
  .custom-input::-webkit-color-swatch-wrapper {
    padding: 0;
  }
  .custom-input::-webkit-color-swatch {
    border: 0;
    border-radius: inherit;
  }
  .custom-field {
    flex: 1;
    max-inline-size: calc(4 * var(--app-swatch-size) + 3 * var(--md-sys-measurement-space100));
  }

  /* Styles: a grid of choices, each a small card with its three colours. */
  .styles {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(calc(3 * var(--app-swatch-size)), 1fr));
    gap: var(--md-sys-measurement-space100);
  }
  .style {
    --state-layer-color: var(--md-sys-color-on-surface);
    --_card: var(--md-sys-color-surface);
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--md-sys-measurement-space50);
    padding: var(--md-sys-measurement-space150);
    border: var(--md-comp-outlined-card-outline-width) solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-sys-shape-corner-medium);
    background-color: var(--_card);
    color: var(--md-sys-color-on-surface);
    text-align: start;
    cursor: pointer;
    transition:
      border-radius var(--app-motion-spring-fast-spatial),
      background-color var(--app-motion-spring-fast-effects),
      border-color var(--app-motion-spring-fast-effects),
      color var(--app-motion-spring-fast-effects);
  }
  .style[aria-pressed="true"] {
    --state-layer-color: var(--md-sys-color-on-secondary-container);
    border-color: transparent;
    --_card: var(--md-sys-color-secondary-container);
    border-radius: var(--md-sys-shape-corner-large);
    background-color: var(--_card);
    color: var(--md-sys-color-on-secondary-container);
  }
  .style-colors {
    display: flex;
    margin-block-end: var(--md-sys-measurement-space50);
  }
  .style-color {
    inline-size: var(--md-sys-measurement-space300);
    block-size: var(--md-sys-measurement-space300);
    border: var(--md-sys-measurement-space25) solid var(--_card);
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--_color);
    /* The cut-out between the dots is the card's colour, and fades with it. */
    transition: border-color var(--app-motion-spring-fast-effects);
  }
  .style-color + .style-color {
    margin-inline-start: calc(-1 * var(--md-sys-measurement-space100));
  }
  .style-name {
    display: inline-flex;
    align-items: center;
    gap: var(--md-sys-measurement-space50);
  }
  /* The check is always there, so choosing a style moves nothing; it grows
     and fades in with the card's colour. */
  .style-check {
    display: inline-flex;
    opacity: 0;
    scale: var(--app-selection-mark-enter-scale);
    transition:
      opacity var(--app-motion-spring-fast-effects),
      scale var(--app-motion-spring-fast-effects);
  }
  .style[aria-pressed="true"] .style-check {
    opacity: 1;
    scale: 1;
  }
  .style-desc {
    color: var(--md-sys-color-on-surface-variant);
    transition: color var(--app-motion-spring-fast-effects);
  }
  .style[aria-pressed="true"] .style-desc {
    color: inherit;
  }

  /* Reduced motion: shapes change at once; the ring, the check and the
     card's colours only fade. */
  @media (prefers-reduced-motion: reduce) {
    .swatch,
    .custom-swatch {
      transition: none;
    }
    .swatch::after,
    .custom-swatch::after,
    .style-check {
      scale: 1;
      transition: opacity var(--app-motion-spring-fast-effects);
    }
    .style {
      transition:
        background-color var(--app-motion-spring-fast-effects),
        border-color var(--app-motion-spring-fast-effects),
        color var(--app-motion-spring-fast-effects);
    }
  }
</style>
