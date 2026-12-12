<script lang="ts">
  import { onDestroy } from "svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import Button from "$lib/ui/Button.svelte";
  import SettingsBlock from "../SettingsBlock.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import Preference from "../Preference.svelte";
  import { openReceiveFolder, pickSaveFolder } from "$lib/platform/files";
  import { IS_MOBILE } from "$lib/platform/platform";
  import { setDefaultOutFolder, setReceiveSortByDate } from "$lib/platform/settings";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { notify } from "$lib/state/snackbar.svelte";
  import { errorText } from "$lib/utils/errors";
  import { joinReceivePath } from "$lib/utils/file-utils";
  import TrustNotice from "../../common/TrustNotice.svelte";

  const { settings } = getAppState();
  const folder = $derived(settings.receiveOptions.outFolder);
  const byDate = $derived(settings.receiveOptions.sortByDate ?? false);
  const today = new Date().toLocaleDateString("de-DE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  const location = $derived(folder || (IS_MOBILE ? "LanDrop storage" : "Downloads"));
  let busy = $state(false);
  let problem = $state("");
  let mounted = true;
  onDestroy(() => {
    mounted = false;
  });

  async function change(write: () => Promise<void>) {
    if (busy) return;
    busy = true;
    problem = "";
    try {
      await write();
    } catch (error) {
      problem = "Couldn't change this setting. " + errorText(error);
      if (!mounted) notify(problem);
    } finally {
      busy = false;
    }
  }

  function setFolder(reset = false) {
    return change(async () => {
      const picked = reset ? "" : await pickSaveFolder();
      if (picked === null || picked === folder) return;
      await setDefaultOutFolder(picked);
      settings.updateReceiveOption("outFolder", picked || undefined);
      notify("Receive folder updated");
    });
  }
</script>

<SettingsSection>
  <SettingsBlock label="Save folder">
    <div class="flex gap-3 items-center">
      <span class="text-primary"><Icon name="folder" filled /></span>
      <span class="select-text wrap-anywhere type-body-medium">
        {byDate ? joinReceivePath(location, today) : location}
      </span>
    </div>
    {#if IS_MOBILE}
      <p class="type-body-medium">
        Received files stay in LanDrop. Press and hold a message and choose Save to keep a copy in
        shared storage.
      </p>
    {/if}
    {#if !IS_MOBILE || folder}
      <div class="flex gap-2 flex-wrap">
        {#if !IS_MOBILE}
          <Button variant="tonal" disabled={busy} onclick={() => setFolder()}>
            {folder ? "Change" : "Choose folder"}
          </Button>
          <Button
            variant="text"
            onclick={() =>
              openReceiveFolder(folder).catch(() => notify("Couldn't open this folder"))}
          >
            Open
          </Button>
        {/if}
        {#if folder}<Button variant="text" disabled={busy} onclick={() => setFolder(true)}>
            Use default
          </Button>{/if}
      </div>
    {/if}
  </SettingsBlock>
  <Preference
    icon="calendar_month"
    label="Sort into date folders"
    description={"A new folder for each day, named like " + today}
    checked={byDate}
    disabled={busy}
    onchange={(enabled) =>
      change(async () => {
        await setReceiveSortByDate(enabled);
        settings.updateReceiveOption("sortByDate", enabled);
      })}
  />
  {#snippet note()}
    {#if problem}<p class="mb-3 text-error type-body-medium" role="alert">{problem}</p>{/if}
    <p class="mb-3">
      LanDrop renames duplicate files to keep both copies.
      {#if !IS_MOBILE}Choose a device in a conversation header to set a different folder for it.{/if}
    </p>
    <TrustNotice />
  {/snippet}
</SettingsSection>
