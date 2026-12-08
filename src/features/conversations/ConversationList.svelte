<!--
  Every device you can reach now, plus conversations kept from earlier.
  Online first by recent activity; offline history under "Earlier".
-->
<script lang="ts">
  import { onDestroy } from "svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import ConversationRow from "./ConversationRow.svelte";
  import { refreshLanDiscovery } from "$lib/platform/lan";
  import { getAppState } from "$lib/state/app-state.svelte";
  import type { Conversation } from "$lib/state/model";
  import { notify } from "$lib/state/snackbar.svelte";

  interface Props {
    onselect?: (id: string) => void;
  }

  let { onselect }: Props = $props();

  const app = getAppState();
  let refreshing = $state(false);
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;

  const online = $derived(app.conversations.filter((c) => c.device.online));
  const earlier = $derived(app.conversations.filter((c) => !c.device.online));

  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      await refreshLanDiscovery();
      notify("Looking for devices…");
    } catch (error) {
      notify(`Couldn't rescan: ${error}`);
    } finally {
      // Let the icon finish a turn even when the scan returns at once.
      refreshTimer = setTimeout(() => (refreshing = false), 900);
    }
  }

  onDestroy(() => clearTimeout(refreshTimer));

  function select(id: string) {
    app.openConversation(id);
    onselect?.(id);
  }
</script>

{#snippet row(conversation: Conversation)}
  {@const id = conversation.device.id}
  <ConversationRow
    {conversation}
    selected={id === app.activeDeviceId}
    draft={app.drafts.byPeer[id]}
    onselect={() => select(id)}
  />
{/snippet}

<nav class="list" aria-label="Conversations">
  <div class="head">
    <span class="title">Devices</span>
    <button
      class="refresh"
      class:spinning={refreshing}
      onclick={refresh}
      aria-label="Rescan for devices"
      title="Rescan for devices"
    >
      <Icon name="refresh" size={20} />
    </button>
  </div>

  <div class="scroll">
    {#if online.length === 0}
      <div class="searching" role="status">
        <span class="radar"><Icon name="radar" size={22} /></span>
        <span>
          {app.devices.discoveryError ||
            "Looking for devices running LanDrop on your network or Tailscale…"}
        </span>
      </div>
    {/if}
    {#each online as conversation (conversation.device.id)}
      {@render row(conversation)}
    {/each}

    {#if earlier.length > 0}
      <div class="section">Earlier</div>
      {#each earlier as conversation (conversation.device.id)}
        {@render row(conversation)}
      {/each}
    {/if}
  </div>
</nav>

<style>
  .list {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 8px 4px 20px;
  }
  .title {
    font-size: 22px;
    font-weight: 600;
    font-variation-settings: "wdth" 115;
    letter-spacing: -0.01em;
  }
  .refresh {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 40px;
    border: none;
    border-radius: 20px;
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
    cursor: pointer;
  }
  .refresh:hover {
    background: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
  }
  .spinning :global(.material-symbols-rounded) {
    animation: spin 0.9s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 4px 8px 12px;
  }
  .section {
    padding: 16px 12px 6px;
    font-size: 13px;
    font-weight: 600;
    color: var(--md-sys-color-on-surface-variant);
  }
  .searching {
    display: flex;
    align-items: center;
    gap: 12px;
    margin: 4px 4px 8px;
    padding: 14px 16px;
    border-radius: 20px;
    background: var(--md-sys-color-surface-container);
    font-size: 13px;
    color: var(--md-sys-color-on-surface-variant);
  }
  .radar {
    display: flex;
    color: var(--md-sys-color-primary);
    animation: pulse 1.8s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.4;
    }
  }
</style>
