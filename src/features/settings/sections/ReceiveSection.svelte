<!--
  Where received files go: the default folder and, optionally, a folder per
  day inside it. The backend owns both; this shows the copy last read or set,
  and writes every change through at once.
-->
<script lang="ts">
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import ListItem from "$lib/ui/ListItem.svelte";
  import Switch from "$lib/ui/Switch.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { pickSaveFolder } from "$lib/platform/files";
  import { setDefaultOutFolder, setReceiveSortByDate } from "$lib/platform/settings";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { notify } from "$lib/state/snackbar.svelte";
  import { errorText } from "$lib/utils/errors";
  import { joinReceivePath } from "$lib/utils/file-utils";

  const { settings } = getAppState();

  const folder = $derived(settings.receiveOptions.outFolder);
  const byDate = $derived(settings.receiveOptions.sortByDate ?? false);
  /** Today's folder name, as the backend writes it: day.month.year. */
  const today = new Date().toLocaleDateString("de-DE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  const example = $derived(
    folder ? (byDate ? joinReceivePath(folder, today) : folder) : byDate ? today : "",
  );

  function clearFolder() {
    settings.updateReceiveOption("outFolder", undefined);
    setDefaultOutFolder("").catch(() => {});
  }

  async function chooseFolder() {
    try {
      const picked = await pickSaveFolder();
      if (picked) {
        settings.updateReceiveOption("outFolder", picked);
        await setDefaultOutFolder(picked);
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

<SettingsSection title="Receiving">
  <ListItem supportingText={folder ?? "Your Downloads folder"}>
    {#snippet leading()}<Icon name="folder" />{/snippet}
    Save folder
    {#snippet trailing()}
      <span class="folder-actions">
        <Button variant="tonal" onclick={chooseFolder}>{folder ? "Change" : "Choose"}</Button>
        {#if folder}
          <IconButton
            title="Back to the default folder"
            aria-label="Clear the save folder"
            onclick={clearFolder}
          >
            <Icon name="close" />
          </IconButton>
        {/if}
      </span>
    {/snippet}
  </ListItem>
  <ListItem supportingText="A new folder for each day, named like {today}">
    {#snippet leading()}<Icon name="calendar_month" />{/snippet}
    Sort into date folders
    {#snippet trailing()}
      <Switch
        aria-label="Sort received files into a folder for each day"
        checked={byDate}
        onchange={(enabled) => {
          settings.updateReceiveOption("sortByDate", enabled);
          setReceiveSortByDate(enabled).catch(() => {});
        }}
      />
    {/snippet}
  </ListItem>
  {#snippet note()}
    <p>
      {#if example}Files received today go to <span class="path">{example}</span>.{/if}
      A file whose name is already taken is renamed, never overwritten. A device can have a folder of
      its own in its device settings.
    </p>
  {/snippet}
</SettingsSection>

<style>
  .folder-actions {
    display: inline-flex;
    align-items: center;
    gap: var(--md-sys-measurement-space50);
  }
  .path {
    color: var(--md-sys-color-on-surface);
    font-family: var(--app-font-mono);
    overflow-wrap: anywhere;
  }
</style>
