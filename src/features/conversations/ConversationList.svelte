<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import SearchField from "$lib/ui/SearchField.svelte";
  import LoadingIndicator from "$lib/ui/LoadingIndicator.svelte";
  import Button from "$lib/ui/Button.svelte";
  import { getAppState } from "$lib/state/app-state.svelte";
  import type { Conversation } from "$lib/state/model";
  import { notify } from "$lib/state/snackbar.svelte";
  import { rescanDevices } from "../peers/discovery";
  import ConversationRow from "./ConversationRow.svelte";
  import type { ProgressTracker } from "$lib/chat/progress-tracker.svelte";
  import { matchesDevice } from "$lib/utils/peer-utils";

  interface Props {
    transfers: ProgressTracker;
    /** A conversation was opened. */
    onselect?: () => void;
    /** Close the drawer the list is in; without it the list has no close button. */
    onclose?: () => void;
  }

  let { transfers, onselect, onclose }: Props = $props();
  const app = getAppState();
  const devices = app.devices;
  let query = $state("");
  let field: SearchField | undefined = $state();
  const search = $derived(query.trim());
  const matches = $derived(app.conversations.filter(({ device }) => matchesDevice(device, search)));
  const online = $derived(matches.filter(({ device }) => device.online));
  const offline = $derived(matches.filter(({ device }) => !device.online));

  export function focusSearch() {
    field?.focus();
  }

  async function refresh() {
    const ok = await rescanDevices(app);
    if (ok) notify("Scanning for devices");
  }

  function select(id?: string) {
    if (!id || !app.openConversation(id)) return;
    query = "";
    onselect?.();
  }
</script>

{#snippet group(title: string, conversations: Conversation[])}
  {#if conversations.length}
    <section aria-label={title}>
      <h3 class="flex items-center gap-2 px-3 py-2 type-title-small text-on-surface-variant">
        {title}<span class="type-label-medium tabular-nums">{conversations.length}</span>
      </h3>
      <div class="segmented-list">
        {#each conversations as conversation (conversation.device.id)}
          {@const id = conversation.device.id}
          <ConversationRow
            {conversation}
            selected={id === app.activeDeviceId}
            progress={conversation.last && transfers.progress.get(conversation.last.id)}
            draft={app.drafts.byPeer[id]}
            onselect={() => select(id)}
          />
        {/each}
      </div>
    </section>
  {/if}
{/snippet}

<nav class="flex flex-col h-full min-h-0" aria-label="Devices and conversations">
  <header class="app-bar mx-2">
    <h2 class="flex-1 ms-2 type-title-large-emphasized">Devices</h2>
    <IconButton title="Rescan for devices" disabled={devices.scanning} onclick={refresh}>
      {#if devices.scanning}<LoadingIndicator size={24} aria-label="Scanning" />
      {:else}<Icon name="refresh" />{/if}
    </IconButton>
    {#if onclose}<IconButton title="Close device list" onclick={onclose}>
        <Icon name="close" />
      </IconButton>{/if}
  </header>
  <div class="px-3 pb-2">
    <SearchField
      bind:this={field}
      bind:value={query}
      label="Search devices"
      count={matches.length}
      onsubmit={() => select(online[0]?.device.id ?? offline[0]?.device.id)}
    />
  </div>
  <div class="flex-1 overflow-y-auto px-3 pb-4 space-y-3">
    {#if devices.discoveryError || (!devices.online.length && !search)}
      <div
        class="flex items-center gap-3 rounded-large p-4 bg-surface text-on-surface-variant"
        role="status"
      >
        <Icon name={devices.discoveryError ? "wifi_off" : "devices"} />
        <p class="type-body-medium flex-1">
          {devices.discoveryError ||
            "No devices online. Open LanDrop on another device on the same network."}
        </p>
        {#if devices.discoveryError}<Button
            variant="tonal"
            disabled={devices.scanning}
            onclick={refresh}
          >
            Retry
          </Button>{/if}
      </div>
    {/if}
    {@render group("Online", online)}
    {@render group("Offline", offline)}
    {#if search && !matches.length}
      <p class="text-center p-6 type-body-medium text-on-surface-variant" role="status">
        No matching devices. Try a name, address or network.
      </p>
    {/if}
  </div>
</nav>

<style>
  nav {
    --search-surface: var(--md-sys-color-surface-container-highest);
  }
</style>
