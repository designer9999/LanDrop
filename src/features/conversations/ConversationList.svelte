<!--
  Every device you can reach now, and the conversations kept from devices that
  are away: two groups, each a segmented list (Components/Lists.txt), most
  recent activity first. While no device is reachable the first group says
  what the app is doing about it, unless the welcome card beside the list
  already does (`quiet`): then the list only says where devices will appear.
-->
<script lang="ts">
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import LoadingIndicator from "$lib/ui/LoadingIndicator.svelte";
  import ConversationRow from "./ConversationRow.svelte";
  import { getAppState } from "$lib/state/app-state.svelte";
  import type { Conversation } from "$lib/state/model";
  import { notify } from "$lib/state/snackbar.svelte";
  import { rescanDevices } from "../peers/discovery";

  interface Props {
    onselect?: (id: string) => void;
    /** The welcome card is beside the list and shows discovery's state; don't repeat it. */
    quiet?: boolean;
  }

  let { onselect, quiet = false }: Props = $props();

  const app = getAppState();
  let refreshing = $state(false);

  const online = $derived(app.conversations.filter((c) => c.device.online));
  const away = $derived(app.conversations.filter((c) => !c.device.online));
  const problem = $derived(app.devices.discoveryError);

  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    const running = await rescanDevices(app);
    refreshing = false;
    // Without devices the status card (or the welcome card) says what happened.
    if (online.length > 0) notify(running ? "Looking for devices…" : app.devices.discoveryError);
  }

  function select(id: string) {
    app.openConversation(id);
    onselect?.(id);
  }
</script>

{#snippet group(title: string, id: string, conversations: Conversation[])}
  <section class="group" aria-labelledby={id}>
    <h3 {id} class="group-title type-title-small">
      {title}
      <span class="group-count">{conversations.length}</span>
    </h3>
    <div class="group-items">
      {#each conversations as conversation (conversation.device.id)}
        {@const deviceId = conversation.device.id}
        <ConversationRow
          {conversation}
          selected={deviceId === app.activeDeviceId}
          draft={app.drafts.byPeer[deviceId]}
          onselect={() => select(deviceId)}
        />
      {/each}
    </div>
  </section>
{/snippet}

<nav class="list" aria-label="Devices and conversations">
  <header class="head">
    <h2 class="type-title-large">Devices</h2>
    {#if refreshing}
      <span class="head-busy"><LoadingIndicator size={24} aria-label="Looking for devices" /></span>
    {:else}
      <IconButton title="Rescan for devices" onclick={refresh}>
        <Icon name="refresh" />
      </IconButton>
    {/if}
  </header>

  <div class="scroll">
    {#if online.length > 0}
      {@render group("Online", "devices-online", online)}
    {:else if quiet}
      <p class="quiet type-body-medium">
        Devices running LanDrop on your network or your tailnet appear here.
      </p>
    {:else}
      <div class="searching" class:searching-problem={!!problem} role="status">
        {#if problem}
          <Icon name="wifi_off" />
        {:else}
          <LoadingIndicator size={32} aria-label="Looking for devices" />
        {/if}
        <div class="searching-text">
          <p class="type-title-small">
            {problem ? "Can't look for devices" : "Looking for devices"}
          </p>
          <p class="type-body-small">
            {problem ||
              "Devices running LanDrop on your network or your tailnet appear here by themselves."}
          </p>
        </div>
        {#if problem}
          <Button variant="tonal" size="xsmall" onclick={refresh}>Retry</Button>
        {/if}
      </div>
    {/if}

    {#if away.length > 0}
      {@render group("Offline", "devices-offline", away)}
    {/if}
  </div>
</nav>

<style>
  .list {
    display: flex;
    flex-direction: column;
    block-size: 100%;
    min-block-size: 0;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    min-block-size: var(--md-comp-app-bar-small-container-height);
    padding-inline: var(--md-sys-measurement-space300) var(--md-sys-measurement-space150);
  }
  .head h2 {
    margin: 0;
  }
  .head-busy {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    inline-size: var(--md-comp-icon-button-small-container-height);
    block-size: var(--md-comp-icon-button-small-container-height);
  }
  .scroll {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: var(--md-sys-measurement-space200);
    min-block-size: 0;
    padding: 0 var(--md-sys-measurement-space150) var(--md-sys-measurement-space200);
    overflow-y: auto;
  }
  .group-title {
    display: flex;
    align-items: baseline;
    gap: var(--md-sys-measurement-space100);
    margin: 0;
    padding: var(--md-sys-measurement-space100) var(--md-sys-measurement-space150);
    color: var(--md-sys-color-on-surface-variant);
  }
  .group-count {
    font: var(--md-sys-typescale-label-medium);
    font-variant-numeric: tabular-nums;
  }
  /* A segmented list: items 2dp apart, the group's own corners clipping the
     outer corners of its first and last item. */
  .group-items {
    display: flex;
    flex-direction: column;
    gap: var(--md-comp-list-segmented-gap);
    border-radius: var(--md-comp-list-container-shape);
    overflow: hidden;
  }

  .quiet {
    margin: 0;
    padding: var(--md-sys-measurement-space100) var(--md-sys-measurement-space150);
    color: var(--md-sys-color-on-surface-variant);
  }

  .searching {
    display: flex;
    align-items: center;
    gap: var(--md-sys-measurement-space150);
    padding: var(--md-sys-measurement-space200);
    border-radius: var(--md-comp-list-container-shape);
    background-color: var(--md-sys-color-surface);
    color: var(--md-sys-color-on-surface-variant);
  }
  .searching-problem {
    color: var(--md-sys-color-error);
  }
  .searching-text {
    flex: 1;
    min-inline-size: 0;
  }
  .searching-text p {
    margin: 0;
  }
  .searching-text p:first-child {
    color: var(--md-sys-color-on-surface);
  }
  .searching-text p:last-child {
    color: var(--md-sys-color-on-surface-variant);
  }
</style>
