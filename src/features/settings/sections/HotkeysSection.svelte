<!--
  The system-wide quick-send shortcut: whether it is on, and which keys.
-->
<script lang="ts">
  import { onMount } from "svelte";
  import Switch from "$lib/ui/Switch.svelte";
  import TextField from "$lib/ui/TextField.svelte";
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

<SettingsSection icon="keyboard" title="Global Hotkeys">
  <div class="flex items-center justify-between py-1 mt-3">
    <div>
      <div class="text-sm text-on-surface">Enable hotkeys</div>
      <div class="text-xs text-on-surface-variant">System-wide shortcuts even when minimized</div>
    </div>
    <Switch
      checked={settings.hotkeys.enabled}
      onchange={(v) => settings.updateHotkeys({ enabled: v })}
    />
  </div>
  {#if platform && !platform.supports_global_hotkeys && settings.hotkeys.enabled}
    <div
      class="mt-2 p-2 rounded text-xs"
      style="background: color-mix(in srgb, var(--md-sys-color-tertiary) 15%, transparent); color: var(--md-sys-color-on-tertiary-container);"
    >
      <strong>Wayland note:</strong> global hotkeys are blocked by Wayland's security model. On
      Hyprland, add to <code>~/.config/hypr/hyprland.conf</code>:<br />
      <code style="font-size: 10px;">
        bind = , F3, exec, hyprctl dispatch focuswindow class:com.landrop.app
      </code>
    </div>
  {/if}
  {#if settings.hotkeys.enabled}
    <div class="mt-3 flex items-center gap-3">
      <div class="flex-1">
        <div style="--tf-bg: var(--md-sys-color-surface-container-low)">
          <TextField
            label="Quick send shortcut"
            value={hotkeyDraft}
            placeholder="e.g. F3"
            error={!!hotkeyProblem}
            supportingText={hotkeyProblem}
            oninput={(e) => {
              hotkeyDraft = (e.target as HTMLInputElement).value.toUpperCase();
            }}
            onblur={commitHotkey}
            onkeydown={(e) => {
              if (e.key === "Enter") commitHotkey();
              else if (e.key === "Escape") discardHotkeyDraft();
            }}
          />
        </div>
      </div>
    </div>
    <div class="text-xs text-on-surface-variant mt-1 opacity-70">
      Press this key anywhere to open file picker and attach to current chat
    </div>
  {/if}
</SettingsSection>
