<!--
  Where received files are saved by default. The backend owns the folder; this
  shows the copy last read or set, and writes every change through at once.
-->
<script lang="ts">
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { pickSaveFolder } from "$lib/platform/files";
  import { setDefaultOutFolder } from "$lib/platform/settings";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { notify } from "$lib/state/snackbar.svelte";
  import { errorText } from "$lib/utils/errors";

  const app = getAppState();
  let open = $state(false);

  function clearFolder() {
    app.settings.updateReceiveOption("outFolder", undefined);
    setDefaultOutFolder("").catch(() => {});
  }

  async function chooseFolder() {
    try {
      const folder = await pickSaveFolder();
      if (folder) {
        app.settings.updateReceiveOption("outFolder", folder);
        await setDefaultOutFolder(folder);
      } else {
        notify(
          "Folder picker dialog was cancelled or unavailable. On Linux Wayland, install xdg-desktop-portal-gtk or xdg-desktop-portal-hyprland.",
        );
      }
    } catch (error) {
      notify(`Folder picker failed: ${errorText(error)}`);
    }
  }
</script>

<SettingsSection
  icon="download"
  title="Receive settings"
  collapsible
  bind:open
  bodyStyle="--tf-bg: var(--color-surface);"
>
  <div>
    <p class="text-xs font-medium text-on-surface-variant mb-2">Default save folder</p>
    {#if app.settings.receiveOptions.outFolder}
      <div
        class="flex items-center gap-2 h-10 px-3 bg-surface-container-lowest border border-outline-variant rounded-xs"
      >
        <span class="text-tertiary"><Icon name="folder" size={16} /></span>
        <span class="flex-1 text-xs text-on-surface font-mono truncate">
          {app.settings.receiveOptions.outFolder}
        </span>
        <button
          class="w-7 h-7 inline-flex items-center justify-center rounded-full
               text-on-surface-variant hover:text-error cursor-pointer bg-transparent border-none"
          onclick={clearFolder}
        >
          <Icon name="close" size={16} />
        </button>
      </div>
    {:else}
      <Button variant="elevated" full onclick={chooseFolder}>
        <Icon name="create_new_folder" size={18} />
        Set save folder
      </Button>
    {/if}
  </div>

  <div class="text-xs text-on-surface-variant mt-1">
    Files with the same name are automatically renamed
  </div>
</SettingsSection>
