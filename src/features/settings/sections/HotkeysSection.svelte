<!--
  The system-wide quick-send shortcut: whether it is on, and which keys.
-->
<script lang="ts">
  import { onMount } from "svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import ListItem from "$lib/ui/ListItem.svelte";
  import Switch from "$lib/ui/Switch.svelte";
  import TextField from "$lib/ui/TextField.svelte";
  import SettingsBlock from "../SettingsBlock.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { getPlatformInfo } from "$lib/platform/platform";
  import type { PlatformInfo } from "$lib/platform/types";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { parseShortcut } from "$lib/utils/shortcut";

  const { settings } = getAppState();
  let platform = $state<PlatformInfo | null>(null);

  onMount(async () => {
    try {
      platform = await getPlatformInfo();
    } catch {
      // Unknown platform: the Wayland note is simply not shown.
    }
  });

  // The shortcut is registered system-wide, so the field is only applied when
  // it is committed (Enter, or leaving the field) — never while it is typed,
  // or every prefix of "CTRL+SHIFT+L" would be a global hotkey for a moment.
  // Writable $derived: follows the saved shortcut, holds the text being typed.
  let hotkeyDraft = $derived(settings.hotkeys.quickSend);
  /** The text that was last refused, so its reason shows only while that text stands. */
  let hotkeyRefused = $state<{ text: string; reason: string } | null>(null);
  const hotkeyProblem = $derived(
    (hotkeyRefused?.text === hotkeyDraft ? hotkeyRefused.reason : "") || settings.hotkeyError,
  );

  function commitHotkey() {
    // Leaving the field as it was is not a change to check.
    if (hotkeyDraft === settings.hotkeys.quickSend) return;
    const checked = parseShortcut(hotkeyDraft);
    if (!checked.ok) {
      hotkeyRefused = { text: hotkeyDraft, reason: checked.reason };
      return;
    }
    hotkeyRefused = null;
    hotkeyDraft = checked.shortcut;
    if (checked.shortcut !== settings.hotkeys.quickSend) {
      settings.updateHotkeys({ quickSend: checked.shortcut });
    }
  }

  function discardHotkeyDraft() {
    hotkeyDraft = settings.hotkeys.quickSend;
  }
</script>

<SettingsSection title="Shortcut">
  <ListItem
    lines={3}
    supportingText="Press a key anywhere, even with LanDrop minimized, to send files to the open conversation"
  >
    {#snippet leading()}<Icon name="keyboard" />{/snippet}
    Quick send
    {#snippet trailing()}
      <Switch
        aria-label="Quick send shortcut"
        checked={settings.hotkeys.enabled}
        onchange={(enabled) => settings.updateHotkeys({ enabled })}
      />
    {/snippet}
  </ListItem>
  {#if settings.hotkeys.enabled}
    <SettingsBlock>
      <TextField
        label="Shortcut"
        mono
        value={hotkeyDraft}
        placeholder="F3"
        error={!!hotkeyProblem}
        supportingText={hotkeyProblem ||
          "A key or a combination such as Ctrl+Shift+L. Enter applies it."}
        spellcheck={false}
        autocomplete="off"
        oninput={(event) => {
          hotkeyDraft = (event.target as HTMLInputElement).value.toUpperCase();
        }}
        onblur={commitHotkey}
        onkeydown={(event) => {
          if (event.key === "Enter") commitHotkey();
          else if (event.key === "Escape") discardHotkeyDraft();
        }}
      />
    </SettingsBlock>
    {#if platform && !platform.supports_global_hotkeys}
      <SettingsBlock>
        <div class="wayland type-body-medium">
          <Icon name="info" />
          <div class="wayland-text">
            <p>
              Wayland does not let apps register global shortcuts. On Hyprland, add this line to
              <code>~/.config/hypr/hyprland.conf</code>:
            </p>
            <code class="wayland-code">
              bind = , F3, exec, hyprctl dispatch focuswindow class:com.landrop.app
            </code>
          </div>
        </div>
      </SettingsBlock>
    {/if}
  {/if}
</SettingsSection>

<style>
  .wayland {
    display: flex;
    align-items: flex-start;
    gap: var(--md-comp-list-list-item-between-space);
  }
  .wayland-text {
    display: flex;
    flex-direction: column;
    gap: var(--md-sys-measurement-space100);
    min-inline-size: 0;
  }
  .wayland-text p {
    margin: 0;
  }
  .wayland code {
    font-family: var(--app-font-mono);
    color: var(--md-sys-color-on-surface);
    overflow-wrap: anywhere;
  }
  .wayland-code {
    display: block;
    padding: var(--md-sys-measurement-space100) var(--md-sys-measurement-space150);
    border-radius: var(--md-sys-shape-corner-small);
    background-color: var(--md-sys-color-surface-container-highest);
  }
</style>
