<!--
  A device's own settings: how it looks in your lists (avatar icon, colour),
  where files from it are saved, and forgetting it. Mounted once per opening
  (see App.svelte), so its fields start from the device's saved settings and
  nothing changes until Save.
-->
<script lang="ts">
  import EditDialog from "$lib/ui/EditDialog.svelte";
  import { choiceGroup } from "$lib/ui/choice-group";
  import ColorSwatches from "$lib/ui/ColorSwatches.svelte";
  import { IS_MOBILE } from "$lib/platform/platform";
  import Button from "$lib/ui/Button.svelte";
  import Dialog from "$lib/ui/Dialog.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import PeerAvatar from "./PeerAvatar.svelte";
  import { getAppState } from "$lib/state/app-state.svelte";
  import type { DiscoveredDevice } from "$lib/state/model";
  import { notify } from "$lib/state/snackbar.svelte";
  import { pickSaveFolder } from "$lib/platform/files";
  import { forgetPeerKey, setPeerOutFolder } from "$lib/platform/settings";
  import { errorText } from "$lib/utils/errors";
  import { peerRouteDescription } from "$lib/utils/peer-utils";

  interface Props {
    open: boolean;
    device: DiscoveredDevice;
    onclose: () => void;
  }

  let { open = $bindable(false), device, onclose }: Props = $props();

  const app = getAppState();
  const uid = $props.id();

  const AVATAR_ICONS = [
    { icon: "person", label: "Person" },
    { icon: "computer", label: "Computer" },
    { icon: "phone_android", label: "Phone" },
    { icon: "home", label: "Home" },
    { icon: "work", label: "Work" },
    { icon: "school", label: "School" },
    { icon: "sports_esports", label: "Games" },
    { icon: "headphones", label: "Headphones" },
    { icon: "photo_camera", label: "Camera" },
    { icon: "movie", label: "Film" },
    { icon: "brush", label: "Brush" },
    { icon: "code", label: "Code" },
  ];
  /** The identity hues, in the order of the theme's avatar roles. */
  const COLOR_NAMES = ["Purple", "Teal", "Red", "Blue", "Magenta", "Green", "Brown", "Slate"];

  const colors = COLOR_NAMES.map((name, i) => ({
    name,
    color: "var(--app-color-avatar" + (i + 1) + ")",
  }));

  // Writable $derived: each starts from the device's saved setting and holds
  // the edit made here until Save.
  let color = $derived(device.color);
  let avatarIcon = $derived(device.avatarIcon);
  let outFolder = $derived(device.outFolder ?? "");
  let confirmingForget = $state(false);
  let forgetting = $state(false);
  let problem = $state("");
  const dirty = $derived(
    device.color !== color ||
      device.avatarIcon !== avatarIcon ||
      (device.outFolder ?? "") !== outFolder,
  );
  const initial = $derived([...device.alias.trim()][0]?.toUpperCase() ?? "?");
  const current = $derived(app.devices.get(device.id) ?? device);

  async function save() {
    if (outFolder !== (device.outFolder ?? "")) await setPeerOutFolder(device.id, outFolder);
    app.devices.updateSettings(device.id, { color, avatarIcon, outFolder: outFolder || undefined });
    notify("Device settings updated");
  }

  async function forget() {
    if (forgetting) return;
    forgetting = true;
    try {
      if (device.outFolder) {
        await setPeerOutFolder(device.id, "");
        app.devices.updateSettings(device.id, { outFolder: undefined });
      }
      await forgetPeerKey(device.id);
      app.forgetDevice(device.id);
      onclose();
      notify("Device forgotten");
    } catch (error) {
      problem = "Couldn't forget this device. " + errorText(error);
    } finally {
      forgetting = false;
    }
  }

  async function chooseFolder() {
    try {
      const folder = await pickSaveFolder();
      if (folder) outFolder = folder;
    } catch (error) {
      notify("Couldn't choose a folder. " + errorText(error));
    }
  }
</script>

<EditDialog bind:open headline="Device settings" {dirty} {save} {onclose}>
  <div class="flex flex-col gap-5">
    <header class="flex items-center gap-4">
      <PeerAvatar
        name={current.alias}
        {color}
        icon={avatarIcon}
        size="large"
        online={current.online}
      />
      <div class="flex flex-col min-w-0">
        <span class="type-title-medium-emphasized text-on-surface wrap-anywhere">
          {current.alias}
        </span>
        <span class="type-body-medium">
          {current.deviceType === "mobile" ? "Phone or tablet" : "Computer"} · {peerRouteDescription(
            current,
          )}
        </span>
        {#if current.ip}<span class="type-body-small select-text">{current.ip}</span>{/if}
      </div>
    </header>
    <section aria-labelledby="{uid}-avatar">
      <h3 id="{uid}-avatar" class="type-title-small">Avatar</h3>
      <div
        class="flex flex-wrap gap-2"
        role="group"
        {@attach choiceGroup}
        aria-labelledby="{uid}-avatar"
      >
        <IconButton
          variant="outlined"
          title="First letter"
          selected={!avatarIcon}
          onclick={() => (avatarIcon = undefined)}
        >
          <span class="type-title-medium" aria-hidden="true">{initial}</span>
        </IconButton>
        {#each AVATAR_ICONS as option (option.icon)}
          <IconButton
            variant="outlined"
            title={option.label}
            selected={avatarIcon === option.icon}
            onclick={() => (avatarIcon = option.icon)}
          >
            <Icon name={option.icon} />
          </IconButton>
        {/each}
      </div>
    </section>

    <section aria-labelledby="{uid}-color">
      <h3 id="{uid}-color" class="type-title-small">Colour</h3>
      <ColorSwatches
        label="Colour"
        {colors}
        selected={color}
        onchange={(index) => (color = index)}
      />
    </section>

    {#if !IS_MOBILE || outFolder}
      <section aria-labelledby="{uid}-folder">
        <h3 id="{uid}-folder" class="type-title-small">Receive folder</h3>
        <p class="type-body-medium wrap-anywhere select-text">
          {outFolder || app.settings.receiveOptions.outFolder || "Default (Downloads)"}
        </p>
        <div class="flex flex-wrap gap-2">
          {#if !IS_MOBILE}
            <Button variant="tonal" onclick={chooseFolder}>
              {outFolder ? "Change" : "Choose folder"}
            </Button>
          {/if}
          {#if outFolder}<Button variant="text" onclick={() => (outFolder = "")}>
              Use default
            </Button>{/if}
        </div>
      </section>
    {/if}
    <div class="border-t border-outline-variant pt-3">
      <Button variant="text" onclick={() => (confirmingForget = true)}>
        <Icon name="delete_forever" />Forget this device
      </Button>
    </div>
  </div>
</EditDialog>

<Dialog
  bind:open={confirmingForget}
  role="alertdialog"
  headline="Forget this device?"
  confirmLabel="Forget"
  confirmDisabled={forgetting}
  dismissible={!forgetting}
  onconfirm={forget}
  onclose={() => (problem = "")}
>
  <p>
    This removes {device.alias}, its saved encryption key, settings, messages and draft. Saved files
    stay in place. LanDrop will remember the device’s key again on the next transfer.
  </p>
  {#if problem}<p class="text-error mt-3" role="alert">{problem}</p>{/if}
</Dialog>

<style>
  header {
    --avatar-ring: var(--md-sys-color-surface-container-high);
  }
  section {
    display: flex;
    flex-direction: column;
    gap: var(--md-sys-measurement-space100);
  }
  h3 {
    color: var(--md-sys-color-on-surface);
  }
</style>
