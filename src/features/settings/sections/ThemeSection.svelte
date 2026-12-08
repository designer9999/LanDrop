<!--
  Appearance: dark or light, the translucent window backdrop, and the seed
  color and scheme variant the palette is generated from.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import Slider from "$lib/ui/Slider.svelte";
  import Switch from "$lib/ui/Switch.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { applyMica } from "$lib/platform/window";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { PRESET_COLORS, VARIANT_INFO, type SchemeVariant } from "$lib/theme/m3-color";
  import { getThemeState } from "$lib/theme/theme-store.svelte";

  const app = getAppState();
  const theme = getThemeState();
  let open = $state(false);

  // Hex input — writable $derived: follows the theme seed, but accepts
  // in-progress local edits until the seed changes again.
  let hexInput = $derived(theme.seedColor.replace("#", ""));

  function onHexInput(e: Event) {
    const val = (e.target as HTMLInputElement).value.replace(/[^0-9a-fA-F]/g, "").slice(0, 6);
    hexInput = val;
    if (val.length === 6) {
      theme.seedColor = "#" + val;
      theme.persist();
    }
  }

  function setSeedColor(color: string) {
    theme.seedColor = color;
    theme.persist();
  }

  function setVariant(v: SchemeVariant) {
    theme.variant = v;
    theme.persist();
  }

  function setMica(enabled: boolean) {
    theme.mica = enabled;
    applyMica(enabled).catch((error) =>
      app.logs.add("warn", `Could not change the window transparency: ${error}`),
    );
  }

  function toggleDark(checked: boolean) {
    theme.isDark = checked;
    // Force mica off when switching to light mode
    if (!checked && theme.mica) setMica(false);
    theme.persist();
  }

  function toggleMica(checked: boolean) {
    // Never allow mica in light mode
    if (checked && !theme.isDark) return;
    setMica(checked);
    theme.persist();
  }

  let opacityTimer: ReturnType<typeof setTimeout> | undefined;
  function onOpacityChange(val: number) {
    theme.micaOpacity = val;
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

<SettingsSection icon="palette" title="Theme" collapsible bind:open bodyClass="gap-6 mt-4">
  <!-- Dark / Light toggle -->
  <div class="theme-row" class:opacity-40={theme.mica}>
    <Icon name="light_mode" size={20} />
    <Switch checked={theme.isDark} disabled={theme.mica} onchange={toggleDark} />
    <Icon name="dark_mode" size={20} />
    <span class="text-xs text-on-surface-variant">
      {theme.mica
        ? "Dark mode (required for transparency)"
        : theme.isDark
          ? "Dark mode"
          : "Light mode"}
    </span>
  </div>

  <!-- Mica / transparent background (Windows 11) -->
  <div class="flex items-center justify-between py-1" class:opacity-40={!theme.isDark}>
    <div>
      <div class="text-sm text-on-surface">Transparency</div>
      <div class="text-xs text-on-surface-variant">
        {!theme.isDark ? "Requires dark mode" : "Blurred translucent background"}
      </div>
    </div>
    <Switch checked={theme.mica} disabled={!theme.isDark} onchange={toggleMica} />
  </div>

  {#if theme.mica}
    <div class="opacity-slider">
      <div class="opacity-labels">
        <span>Clear</span>
        <span>{theme.micaOpacity}%</span>
        <span>Opaque</span>
      </div>
      <Slider
        min={0}
        max={100}
        step={1}
        aria-label="Background transparency"
        bind:value={theme.micaOpacity}
        oninput={onOpacityChange}
      />
    </div>
  {/if}

  <!-- Seed Color -->
  <section>
    <h3 class="section-label">Seed color</h3>
    <div class="seed-row">
      <input
        type="color"
        value={theme.seedColor}
        oninput={(e) => setSeedColor((e.target as HTMLInputElement).value)}
        class="color-picker"
      />
      <div class="hex-input-wrap">
        <span class="hex-hash">#</span>
        <input value={hexInput} oninput={onHexInput} maxlength="6" class="hex-input" />
      </div>
    </div>
    <div class="preset-grid">
      {#each PRESET_COLORS as color (color)}
        <button
          onclick={() => setSeedColor(color)}
          class="preset-swatch"
          class:preset-active={theme.seedColor.toLowerCase() === color.toLowerCase()}
          style="--swatch-color: {color};"
          title={color}
        ></button>
      {/each}
    </div>
  </section>

  <!-- Scheme Variant -->
  <section>
    <h3 class="section-label">Scheme variant</h3>
    <div class="variant-grid">
      {#each VARIANT_INFO as v (v.id)}
        <button
          onclick={() => setVariant(v.id)}
          class="variant-card"
          class:variant-active={theme.variant === v.id}
        >
          <div class="variant-name">{v.name}</div>
          <div class="variant-desc">{v.desc}</div>
        </button>
      {/each}
    </div>
  </section>
</SettingsSection>

<style>
  .theme-row {
    display: flex;
    align-items: center;
    gap: 12px;
    color: var(--md-sys-color-on-surface-variant);
  }

  .section-label {
    font-size: 11px;
    font-weight: 500;
    color: var(--md-sys-color-on-surface-variant);
    margin: 0 0 8px;
    text-transform: uppercase;
    letter-spacing: 0.5px;
  }

  .seed-row {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 12px;
  }

  .color-picker {
    width: 48px;
    height: 48px;
    border-radius: 12px;
    border: 1px solid var(--md-sys-color-outline-variant);
    cursor: pointer;
    padding: 0;
    background: none;
  }
  .color-picker::-webkit-color-swatch-wrapper {
    padding: 0;
  }
  .color-picker::-webkit-color-swatch {
    border: none;
    border-radius: 12px;
  }

  .hex-input-wrap {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 6px 12px;
    border-radius: 8px;
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
  }
  .hex-hash {
    font-size: 13px;
    font-weight: 500;
    color: var(--md-sys-color-on-surface-variant);
  }
  .hex-input {
    width: 72px;
    background: transparent;
    border: none;
    outline: none;
    color: var(--md-sys-color-on-surface);
    font-size: 14px;
    font-family: var(--font-mono);
    font-weight: 600;
    text-transform: uppercase;
  }

  .preset-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 2px;
  }
  .preset-swatch {
    width: 28px;
    height: 28px;
    border-radius: 6px;
    border: 2px solid transparent;
    background: var(--swatch-color);
    cursor: pointer;
    transition:
      transform var(--md-spring-fast-spatial-dur) var(--md-spring-fast-spatial),
      border-color var(--md-spring-fast-effects-dur) var(--md-spring-fast-effects);
  }
  .preset-swatch:hover {
    transform: scale(1.15);
  }
  .preset-active {
    border-color: var(--md-sys-color-on-surface);
    transform: scale(1.15);
  }

  .variant-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
  }
  .variant-card {
    padding: 10px;
    border-radius: 12px;
    text-align: left;
    cursor: pointer;
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface-container-high);
    color: var(--md-sys-color-on-surface-variant);
    transition:
      background var(--md-spring-fast-effects-dur) var(--md-spring-fast-effects),
      border-color var(--md-spring-fast-effects-dur) var(--md-spring-fast-effects);
  }
  .variant-card:hover {
    background: var(--md-sys-color-surface-container-highest);
  }
  .variant-active {
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
    border-color: var(--md-sys-color-primary);
    border-width: 2px;
  }
  .variant-name {
    font-size: 12px;
    font-weight: 500;
  }
  .variant-desc {
    font-size: 10px;
    opacity: 0.7;
    margin-top: 2px;
  }

  .opacity-slider {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .opacity-labels {
    display: flex;
    justify-content: space-between;
    font-size: 10px;
    color: var(--md-sys-color-on-surface-variant);
    opacity: 0.7;
  }
</style>
