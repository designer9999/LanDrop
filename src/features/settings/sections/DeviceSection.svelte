<!--
  This device as others see it: its name, which can be changed here, its ID
  and its address on the network.
-->
<script lang="ts">
  import { onMount } from "svelte";
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import ListItem from "$lib/ui/ListItem.svelte";
  import TextField from "$lib/ui/TextField.svelte";
  import SettingsBlock from "../SettingsBlock.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { IS_MOBILE } from "$lib/platform/platform";
  import { getDeviceIdentity, setDeviceAlias } from "$lib/platform/settings";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { notify } from "$lib/state/snackbar.svelte";

  const app = getAppState();
  let deviceAlias = $state("");
  let deviceId = $state("");
  let renaming = $state(false);
  /** Text in the rename field; the shown name changes only when it is saved. */
  let aliasDraft = $state("");

  onMount(async () => {
    try {
      const identity = await getDeviceIdentity();
      deviceAlias = identity.alias;
      deviceId = identity.id;
    } catch {
      // The name stays empty; renaming still works once the backend answers.
    }
  });

  function startRenaming() {
    aliasDraft = deviceAlias;
    renaming = true;
  }

  async function saveAlias() {
    const trimmed = aliasDraft.trim();
    if (!trimmed) return;
    try {
      const applied = await setDeviceAlias(trimmed);
      deviceAlias = applied || trimmed;
      renaming = false;
      notify("Device name updated — broadcasting new name");
    } catch {
      notify("Failed to update device name");
    }
  }
</script>

<SettingsSection title="This device">
  {#if renaming}
    <SettingsBlock>
      <TextField
        label="Device name"
        bind:value={aliasDraft}
        autofocus
        maxlength={64}
        supportingText="Other devices see this name. A change is broadcast right away."
        onkeydown={(event) => {
          if (event.key === "Enter") void saveAlias();
          else if (event.key === "Escape") renaming = false;
        }}
      />
      <div class="actions">
        <Button variant="text" onclick={() => (renaming = false)}>Cancel</Button>
        <Button variant="tonal" disabled={!aliasDraft.trim()} onclick={saveAlias}>Save</Button>
      </div>
    </SettingsBlock>
  {:else}
    <ListItem supportingText="The name other devices see">
      {#snippet leading()}
        <Icon name={IS_MOBILE ? "smartphone" : "computer"} />
      {/snippet}
      {deviceAlias || "…"}
      {#snippet trailing()}
        <IconButton title="Rename this device" onclick={startRenaming}>
          <Icon name="edit" />
        </IconButton>
      {/snippet}
    </ListItem>
  {/if}
  <ListItem supportingText={app.devices.localIp}>
    {#snippet leading()}<Icon name="lan" />{/snippet}
    Address on this network
  </ListItem>
  <ListItem supportingText={deviceId || "…"}>
    {#snippet leading()}<Icon name="fingerprint" />{/snippet}
    Device ID
  </ListItem>
</SettingsSection>

<style>
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--md-sys-measurement-space100);
  }
</style>
