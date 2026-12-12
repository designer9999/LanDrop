<!--
  Appearance: dark or light, the translucent window backdrop, and the colour
  and style the palette is generated from. Each style choice previews its
  own primary, secondary and tertiary colours for the current colour.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import Button from "$lib/ui/Button.svelte";
  import Preference from "../Preference.svelte";
  import { choiceGroup } from "$lib/ui/choice-group";
  import { notify } from "$lib/state/snackbar.svelte";
  import Slider from "$lib/ui/Slider.svelte";

  import TextField from "$lib/ui/TextField.svelte";
  import ColorSwatches from "$lib/ui/ColorSwatches.svelte";
  import SettingsBlock from "../SettingsBlock.svelte";
  import SettingsSection from "../SettingsSection.svelte";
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
  import { DEFAULT_CONFIG, getThemeState } from "$lib/theme/theme-store.svelte";
  import { errorText } from "$lib/utils/errors";

  const app = getAppState();
  const theme = getThemeState();
  const uid = $props.id();

  // Hex field — writable $derived: follows the theme seed, but holds an
  // edit in progress until the seed changes again.
  let hexInput = $derived(theme.seedColor.replace("#", "").toUpperCase());
  const preset = $derived(
    PRESET_COLORS.findIndex((color) => color.toLowerCase() === theme.seedColor.toLowerCase()),
  );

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
    applyMica(enabled).catch((error) => {
      app.logs.add("warn", "Could not change window transparency. " + errorText(error));
      if (enabled && theme.mica) {
        theme.mica = false;
        theme.persist();
        void applyMica(false).catch(() => {});
        notify("Window transparency is unavailable");
      }
    });
  }

  function reset() {
    const { isDark, seedColor, variant, mica, micaOpacity } = theme;
    function apply(config: typeof DEFAULT_CONFIG) {
      const changed = theme.mica !== config.mica;
      Object.assign(theme, config);
      if (changed) setMica(config.mica);
      theme.persist();
    }
    apply(DEFAULT_CONFIG);
    notify("Appearance reset", () => apply({ isDark, seedColor, variant, mica, micaOpacity }));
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

<SettingsSection>
  <Preference
    label="Dark theme"
    icon="dark_mode"
    description={theme.mica
      ? "Turning this off also disables transparency"
      : "Light text on dark surfaces"}
    checked={theme.isDark}
    onchange={toggleDark}
  />
  {#if !IS_MOBILE}
    <Preference
      label="Translucent window"
      icon="blur_on"
      description={theme.isDark
        ? "Show the desktop behind LanDrop"
        : "Available with the dark theme"}
      checked={theme.mica}
      disabled={!theme.isDark}
      onchange={toggleMica}
    />
    {#if theme.mica}
      <SettingsBlock label="Window opacity">
        <div class="flex items-center gap-3">
          <span class="type-label-medium">Clear</span>
          <div class="flex-1 min-w-0">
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
    <ColorSwatches
      label="Preset colours"
      colors={PRESETS}
      selected={preset}
      onchange={(index) => setSeedColor(PRESETS[index].color)}
    />
    <div class="flex items-center gap-4">
      <span class="color-swatch" class:color-swatch-chosen={preset < 0}>
        <input
          type="color"
          class="custom-input size-full cursor-pointer"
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
          maxlength={7}
          error={hexInput.length !== 6}
          supportingText={hexInput.length !== 6 ? "Enter six hex digits." : ""}
          onkeydown={(event) => {
            if (event.key === "Escape" && hexInput.length !== 6) {
              event.preventDefault();
              hexInput = theme.seedColor.slice(1).toUpperCase();
            }
          }}
          spellcheck={false}
          autocomplete="off"
          oninput={onHexInput}
        />
      </div>
    </div>
  </SettingsBlock>

  <SettingsBlock label="Palette style">
    <div class="styles grid gap-2" role="group" aria-label="Palette style" {@attach choiceGroup}>
      {#each previews as style (style.id)}
        {@const chosen = theme.variant === style.id}
        <button
          type="button"
          class="style flex flex-col items-start gap-1 p-3 rounded-medium text-start cursor-pointer state-layer focus-ring-inner"
          aria-pressed={chosen}
          aria-describedby="{uid}-{style.id}"
          onclick={() => setVariant(style.id)}
        >
          <span class="flex mb-1" aria-hidden="true">
            {#each style.colors as color, index (index)}
              <span class="style-color size-6 rounded-full" style:--_color={color}></span>
            {/each}
          </span>
          <span class="inline-flex items-center gap-1 type-label-large">
            {style.name}
            <span class="style-check"><Icon name="check" size={18} /></span>
          </span>
          <span id="{uid}-{style.id}" class="style-desc type-body-small">{style.desc}</span>
        </button>
      {/each}
    </div>
  </SettingsBlock>
  {#snippet note()}
    <Button variant="text" onclick={reset}><Icon name="restart_alt" />Reset appearance</Button>
  {/snippet}
</SettingsSection>

<style>
  .custom-input {
    border-radius: inherit;
    background: none;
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
  }
  .style {
    --state-layer-color: var(--md-sys-color-on-surface);
    --_card: var(--md-sys-color-surface);
    border: var(--md-comp-outlined-card-outline-width) solid var(--md-sys-color-outline-variant);
    background-color: var(--_card);
    color: var(--md-sys-color-on-surface);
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
  .style-color {
    border: var(--md-sys-measurement-space25) solid var(--_card);
    background-color: var(--_color);
    /* The cut-out between the dots is the card's colour, and fades with it. */
    transition: border-color var(--app-motion-spring-fast-effects);
  }
  .style-color + .style-color {
    margin-inline-start: calc(-1 * var(--md-sys-measurement-space100));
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
