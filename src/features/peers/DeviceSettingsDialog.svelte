<!--
  A device's own settings: how it looks in your lists (avatar icon, colour),
  where files from it are saved, and forgetting it. Mounted once per opening
  (see App.svelte), so its fields start from the device's saved settings and
  nothing changes until Save.
-->
<script lang="ts">
  import { tick } from "svelte";
  import Button from "$lib/ui/Button.svelte";
  import Dialog from "$lib/ui/Dialog.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import PeerAvatar from "./PeerAvatar.svelte";
  import { getAppState } from "$lib/state/app-state.svelte";
  import type { DiscoveredDevice } from "$lib/state/model";
  import { notify } from "$lib/state/snackbar.svelte";
  import { pickSaveFolder } from "$lib/platform/files";
  import { setPeerOutFolder } from "$lib/platform/settings";
  import { AVATAR_COLOR_COUNT } from "$lib/theme/m3-color";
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

  // Writable $derived: each starts from the device's saved setting and holds
  // the edit made here until Save.
  let color = $derived(device.color);
  let avatarIcon = $derived(device.avatarIcon);
  let outFolder = $derived(device.outFolder ?? "");
  let confirmingForget = $state(false);
  let forgetSection: HTMLElement | undefined = $state();

  /**
   * Swap "Forget this device" and its confirmation. The button that was
   * pressed goes away, so the keyboard moves to the safe choice that takes
   * its place (Keep, or the forget button again), which also scrolls the
   * confirmation into view when the dialog is short.
   */
  async function setConfirmingForget(confirming: boolean) {
    confirmingForget = confirming;
    await tick();
    forgetSection?.querySelector<HTMLElement>("[data-forget-focus]")?.focus();
  }

  const initial = $derived([...device.alias.trim()][0]?.toUpperCase() ?? "?");
  const kind = $derived(device.deviceType === "mobile" ? "Phone or tablet" : "Computer");

  function handleSave() {
    const { id, alias, outFolder: previousFolder } = device;
    app.devices.updateSettings(id, {
      color,
      avatarIcon,
      outFolder: outFolder || undefined,
    });
    // Rust owns receive folders — write through at the moment of action, and
    // put the display copy back if the write did not go through.
    setPeerOutFolder(id, outFolder).catch((error) => {
      app.devices.updateSettings(id, { outFolder: previousFolder });
      app.logs.add("error", `Could not save the folder for ${alias}: ${errorText(error)}`);
      notify(`Couldn't save the folder for ${alias}`);
    });
    open = false;
    onclose();
  }

  function handleForget() {
    app.forgetDevice(device.id);
    open = false;
    onclose();
  }

  async function chooseFolder() {
    const folder = await pickSaveFolder();
    if (folder) outFolder = folder;
  }
</script>

<Dialog bind:open headline="Device settings" confirmLabel="Save" onconfirm={handleSave} {onclose}>
  <div class="device">
    <header class="who">
      <PeerAvatar
        name={device.alias}
        {color}
        icon={avatarIcon}
        size="large"
        online={device.online}
      />
      <div class="who-text">
        <span class="who-name type-title-large">{device.alias}</span>
        <span class="type-body-medium">
          {kind}{#if device.ip}<span class="who-address"> · {device.ip}</span>{/if}
        </span>
        <span class="who-status type-body-medium">
          <Icon
            name={!device.online
              ? "cloud_off"
              : device.network === "tailscale"
                ? "vpn_lock"
                : "lan"}
            size={20}
          />
          {device.online ? `Online · ${peerRouteDescription(device)}` : "Offline"}
        </span>
      </div>
    </header>

    <section aria-labelledby="{uid}-avatar">
      <h3 id="{uid}-avatar" class="type-title-small">Avatar</h3>
      <div class="options" role="group" aria-labelledby="{uid}-avatar">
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
      <div class="options" role="group" aria-labelledby="{uid}-color">
        {#each { length: AVATAR_COLOR_COUNT }, index (index)}
          <button
            type="button"
            class="swatch touch-target"
            style:--_color="var(--app-color-avatar{index + 1})"
            aria-label={COLOR_NAMES[index] ?? `Colour ${index + 1}`}
            aria-pressed={index === color}
            onclick={() => (color = index)}
          >
            <span class="swatch-check"><Icon name="check" size={20} /></span>
          </button>
        {/each}
      </div>
    </section>

    <section aria-labelledby="{uid}-folder">
      <h3 id="{uid}-folder" class="type-title-small">Save files from this device to</h3>
      {#if outFolder}
        <div class="folder">
          <Icon name="folder" />
          <span class="folder-path type-body-medium" title={outFolder}>{outFolder}</span>
          <IconButton
            title="Use the default folder"
            aria-label="Clear the folder"
            onclick={() => (outFolder = "")}
          >
            <Icon name="close" />
          </IconButton>
        </div>
      {:else}
        <p class="hint type-body-medium">The default folder from Settings.</p>
        <Button variant="outlined" onclick={chooseFolder}>
          <Icon name="create_new_folder" />
          Choose a folder
        </Button>
      {/if}
    </section>

    <section class="forget" bind:this={forgetSection}>
      {#if confirmingForget}
        <p class="hint type-body-medium" role="alert">
          Forget {device.alias}? Its messages here are deleted too. Received files stay where they
          are.
        </p>
        <div class="forget-actions">
          <Button variant="error" onclick={handleForget}>Forget</Button>
          <Button variant="text" data-forget-focus onclick={() => setConfirmingForget(false)}>
            Keep
          </Button>
        </div>
      {:else}
        <Button variant="outlined" data-forget-focus onclick={() => setConfirmingForget(true)}>
          <Icon name="delete_forever" />
          Forget this device
        </Button>
      {/if}
    </section>
  </div>
</Dialog>

<style>
  .device {
    display: flex;
    flex-direction: column;
    gap: var(--md-sys-measurement-space300);
    color: var(--md-sys-color-on-surface-variant);
  }
  section {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--md-sys-measurement-space100);
  }
  h3,
  p {
    margin: 0;
  }
  h3 {
    color: var(--md-sys-color-on-surface);
  }

  .who {
    display: flex;
    align-items: center;
    gap: var(--md-sys-measurement-space200);
    /* The presence mark is cut out of the avatar in the dialog's own colour. */
    --avatar-ring: var(--md-sys-color-surface-container-high);
  }
  .who-text {
    display: flex;
    flex-direction: column;
    min-inline-size: 0;
  }
  .who-name {
    overflow: hidden;
    color: var(--md-sys-color-on-surface);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .who-address {
    font-family: var(--app-font-mono);
  }
  .who-status {
    display: inline-flex;
    align-items: center;
    gap: var(--md-sys-measurement-space50);
  }

  /* Pickers: 40dp choices 8dp apart, so their 48dp targets meet without overlapping. */
  .options {
    display: flex;
    flex-wrap: wrap;
    gap: var(--md-sys-measurement-space100);
  }
  .swatch {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    inline-size: var(--app-swatch-size);
    block-size: var(--app-swatch-size);
    padding: 0;
    border: 0;
    /* Fully rounded as half its side, a length the corner can morph from
       (never md.sys.shape.corner.full; see fullCornerPx in tokens.ts). */
    border-radius: calc(var(--app-swatch-size) / 2);
    background-color: var(--_color);
    color: var(--app-color-on-avatar);
    cursor: pointer;
    transition: border-radius var(--app-motion-spring-fast-spatial);
  }
  /* The chosen one is marked by a check and by its shape, not by colour. The
     check is always there, unseen until chosen, and grows as it fades in. */
  .swatch[aria-pressed="true"] {
    border-radius: var(--md-sys-shape-corner-medium);
  }
  .swatch-check {
    display: inline-flex;
    opacity: 0;
    scale: var(--app-selection-mark-enter-scale);
    transition:
      opacity var(--app-motion-spring-fast-effects),
      scale var(--app-motion-spring-fast-effects);
  }
  .swatch[aria-pressed="true"] .swatch-check {
    opacity: 1;
    scale: 1;
  }

  .folder {
    display: flex;
    align-items: center;
    align-self: stretch;
    gap: var(--md-sys-measurement-space150);
    padding-inline-start: var(--md-sys-measurement-space200);
    padding-inline-end: var(--md-sys-measurement-space50);
    min-block-size: var(--md-comp-list-list-item-one-line-container-height);
    border-radius: var(--md-sys-shape-corner-medium);
    background-color: var(--md-sys-color-surface-container-highest);
  }
  .folder-path {
    flex: 1;
    min-inline-size: 0;
    overflow: hidden;
    color: var(--md-sys-color-on-surface);
    font-family: var(--app-font-mono);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .forget {
    padding-block-start: var(--md-sys-measurement-space200);
    border-block-start: var(--md-comp-divider-thickness) solid var(--md-sys-color-outline-variant);
    align-self: stretch;
  }
  .forget-actions {
    display: flex;
    gap: var(--md-spec-dialog-padding-between-buttons);
  }

  @media (prefers-reduced-motion: reduce) {
    .swatch {
      transition: none;
    }
    .swatch-check {
      scale: 1;
      transition: opacity var(--app-motion-spring-fast-effects);
    }
  }
</style>
