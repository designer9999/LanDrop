<!--
  The system-wide quick-send shortcut: whether it is on, and which keys.
-->
<script lang="ts">
  import { onMount } from "svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import { commands, shortcut } from "$lib/ui/commands";
  import Button from "$lib/ui/Button.svelte";
  import { DEFAULT_HOTKEYS } from "$lib/state/model";
  import Preference from "../Preference.svelte";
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

<SettingsSection>
  <Preference
    label="Quick send"
    icon="keyboard"
    description="Add selected or copied files to the open chat from any app. Review them before sending."
    checked={settings.hotkeys.enabled}
    onchange={(enabled) => settings.updateHotkeys({ enabled })}
  />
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
          else if (event.key === "Escape" && hotkeyDraft !== settings.hotkeys.quickSend) {
            event.preventDefault();
            discardHotkeyDraft();
          }
        }}
      />
      {#if hotkeyDraft !== DEFAULT_HOTKEYS.quickSend}
        <div>
          <Button
            variant="text"
            onclick={() => {
              hotkeyDraft = DEFAULT_HOTKEYS.quickSend;
              commitHotkey();
            }}
          >
            Reset to {DEFAULT_HOTKEYS.quickSend}
          </Button>
        </div>
      {/if}
    </SettingsBlock>
    {#if platform && !platform.supports_global_hotkeys}
      <SettingsBlock>
        <div
          class="wayland flex items-start gap-(--md-comp-list-list-item-between-space) type-body-medium"
        >
          <Icon name="info" />
          <div class="flex flex-col gap-2 min-w-0">
            <p>
              Wayland does not let apps register global shortcuts. On Hyprland, add this line to
              <code>~/.config/hypr/hyprland.conf</code>:
            </p>
            <code class="block py-2 px-3 rounded-small bg-surface-container-highest">
              bind = , F3, exec, hyprctl dispatch focuswindow class:com.landrop.app
            </code>
          </div>
        </div>
      </SettingsBlock>
    {/if}
  {/if}
  <SettingsBlock label="In LanDrop">
    <dl class="grid grid-cols-[1fr_auto] items-center gap-3 type-body-medium">
      {#each Object.entries(commands) as [id, command] (id)}
        <dt>{command.label}</dt>
        <dd class="text-end"><kbd>{shortcut(id as keyof typeof commands)}</kbd></dd>
      {/each}
      <dt>New line</dt>
      <dd class="text-end"><kbd>Shift+Enter</kbd></dd>
      <dt>Edit last message</dt>
      <dd class="text-end"><kbd>↑</kbd></dd>
      <dt>Close or go back</dt>
      <dd class="text-end"><kbd>Esc</kbd></dd>
    </dl>
  </SettingsBlock>
</SettingsSection>

<style>
  .wayland code {
    font-family: var(--app-font-mono);
    color: var(--md-sys-color-on-surface);
    overflow-wrap: anywhere;
  }
</style>
