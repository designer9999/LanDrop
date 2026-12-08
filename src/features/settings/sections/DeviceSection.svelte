<!--
  This device as others see it: its name, which can be changed here, and its ID.
-->
<script lang="ts">
  import { onMount } from "svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { getDeviceIdentity, setDeviceAlias } from "$lib/platform/settings";
  import { notify } from "$lib/state/snackbar.svelte";

  let open = $state(false);
  let deviceAlias = $state("");
  let deviceId = $state("");
  let aliasEditing = $state(false);
  /** Text in the rename field; the shown name changes only when it is saved. */
  let aliasDraft = $state("");

  onMount(async () => {
    try {
      const identity = await getDeviceIdentity();
      deviceAlias = identity.alias;
      deviceId = identity.id;
    } catch {
      // The name stays "Loading..."; renaming still works once the backend answers.
    }
  });

  function startRenaming() {
    aliasDraft = deviceAlias;
    aliasEditing = true;
  }

  async function saveAlias() {
    const trimmed = aliasDraft.trim();
    if (!trimmed) return;
    try {
      const applied = await setDeviceAlias(trimmed);
      deviceAlias = applied || trimmed;
      aliasEditing = false;
      notify("Device name updated — broadcasting new name");
    } catch {
      notify("Failed to update device name");
    }
  }
</script>

<SettingsSection icon="devices" title="This Device" collapsible bind:open>
  <div class="flex items-center gap-3 p-4 rounded-xl bg-surface-container">
    <div class="flex items-center justify-center w-10 h-10 rounded-lg bg-primary text-on-primary">
      <Icon name="computer" size={20} />
    </div>
    <div class="flex-1 min-w-0">
      {#if aliasEditing}
        <div class="flex items-center gap-2">
          <input
            class="flex-1 bg-transparent border-b border-primary outline-none text-sm text-on-surface py-1"
            bind:value={aliasDraft}
            onkeydown={(e) => {
              if (e.key === "Enter") void saveAlias();
              if (e.key === "Escape") aliasEditing = false;
            }}
          />
          <button
            class="w-7 h-7 inline-flex items-center justify-center rounded-full
                   text-primary cursor-pointer bg-transparent border-none"
            onclick={saveAlias}
          >
            <Icon name="check" size={18} />
          </button>
        </div>
      {:else}
        <button
          class="flex items-center gap-1 text-sm text-on-surface font-medium cursor-pointer
                 bg-transparent border-none p-0 hover:text-primary"
          onclick={startRenaming}
          title="Click to rename"
        >
          {deviceAlias || "Loading..."}
          <Icon name="edit" size={14} />
        </button>
      {/if}
      <div class="text-xs text-on-surface-variant font-mono mt-1 truncate opacity-50">
        {deviceId}
      </div>
    </div>
  </div>

  <div class="text-xs text-on-surface-variant">
    Other devices on your network will see this name. Changes are broadcast right away.
  </div>
</SettingsSection>
