<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import ListItem from "$lib/ui/ListItem.svelte";
  import TextField from "$lib/ui/TextField.svelte";
  import EditDialog from "$lib/ui/EditDialog.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { IS_MOBILE } from "$lib/platform/platform";
  import { getDeviceIdentity, setDeviceAlias } from "$lib/platform/settings";
  import { copyToClipboard } from "$lib/platform/clipboard";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { notify } from "$lib/state/snackbar.svelte";
  import TrustNotice from "../../common/TrustNotice.svelte";

  const { devices } = getAppState();
  let renaming = $state(false);
  let draft = $state("");
  const alias = $derived(devices.identity?.alias ?? "");
  const name = $derived(draft.trim());
  // The mDNS name has a byte limit, not a UTF-16 character limit (identity.rs).
  const error = $derived(
    !name
      ? "Enter a device name."
      : new TextEncoder().encode(name).length > 63
        ? "Use a shorter name. The limit is 63 UTF-8 bytes."
        : "",
  );

  async function save() {
    const applied = await setDeviceAlias(name);
    if (devices.identity) devices.identity = { ...devices.identity, alias: applied };
    notify("Device name updated");
  }

  async function reload() {
    try {
      devices.identity = await getDeviceIdentity();
    } catch {
      notify("Couldn't read the device identity. Try again.");
    }
  }

  async function copy(value: string) {
    try {
      await copyToClipboard(value);
      notify("Copied to clipboard");
    } catch {
      notify("Couldn't copy to the clipboard");
    }
  }
</script>

{#snippet detail(label: string, icon: string, value: string)}
  <ListItem supportingText={value}>
    {#snippet leading()}<Icon name={icon} />{/snippet}
    {label}
    {#snippet trailing()}
      <IconButton title={"Copy " + label.toLowerCase()} onclick={() => copy(value)}>
        <Icon name="content_copy" size={20} />
      </IconButton>
    {/snippet}
  </ListItem>
{/snippet}

<SettingsSection>
  {#if devices.identity}
    <ListItem
      supportingText="Visible to other devices on your network"
      aria-label="Rename this device"
      onclick={() => {
        draft = alias;
        renaming = true;
      }}
    >
      {#snippet leading()}
        <span
          class="grid place-items-center bg-primary-container text-on-primary-container size-12 rounded-large"
        >
          <Icon name={IS_MOBILE ? "smartphone" : "computer"} />
        </span>
      {/snippet}
      <span class="type-title-medium-emphasized">{alias}</span>
      {#snippet trailing()}<Icon name="edit" />{/snippet}
    </ListItem>
    {@render detail("Device ID", "fingerprint", devices.identity.id)}
  {:else}
    <ListItem onclick={reload} supportingText="Try again">Device identity unavailable</ListItem>
  {/if}
  {@render detail("Network address", "lan", devices.localIp)}
  {#snippet note()}<TrustNotice />{/snippet}
</SettingsSection>

<EditDialog
  bind:open={renaming}
  headline="Rename this device"
  {save}
  dirty={name !== alias}
  valid={!error}
>
  <TextField
    label="Device name"
    bind:value={draft}
    autofocus
    error={!!error}
    supportingText={error || "This name is visible to other devices on your network."}
  />
</EditDialog>
