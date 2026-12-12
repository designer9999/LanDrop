<script lang="ts">
  import { messagePreview } from "$lib/chat/message-reducers";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { matchesDevice, peerRouteLabel } from "$lib/utils/peer-utils";
  import Dialog from "$lib/ui/Dialog.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import ListItem from "$lib/ui/ListItem.svelte";
  import SearchField from "$lib/ui/SearchField.svelte";
  import PeerAvatar from "../peers/PeerAvatar.svelte";
  import { getChatContext } from "./chat-context";

  let { id, onclose }: { id: string; onclose: () => void } = $props();
  const app = getAppState();
  const { controller } = getChatContext();
  let open = $state(true);
  let query = $state("");
  let chosen = $state<string>();
  const message = $derived(app.messages.get(id));
  const devices = $derived(
    app.devices.online.filter((d) => d.id !== message?.peerId && matchesDevice(d, query)),
  );
  const target = $derived(devices.find((d) => d.id === chosen));
  function forward() {
    if (!target || !message || message.deleted) return;
    void controller.forward(id, target.id);
    onclose();
  }
</script>

<Dialog
  bind:open
  headline="Forward message"
  confirmLabel="Forward"
  confirmDisabled={!target || !message || message.deleted}
  onconfirm={forward}
  {onclose}
>
  {#if !message || message.deleted}
    <p role="status">This message is no longer available.</p>
  {:else}
    <div class="flex flex-col gap-3">
      <p class="truncate">{messagePreview(message)}</p>
      <div style:--search-surface="var(--md-sys-color-surface)">
        <SearchField
          label="Find an online device"
          bind:value={query}
          count={devices.length}
          onsubmit={() => (chosen = devices[0]?.id)}
        />
      </div>
      <div class="segmented-list">
        {#each devices as device (device.id)}
          <ListItem
            selected={target === device}
            onclick={() => (chosen = device.id)}
            supportingText={[peerRouteLabel(device), device.ip].filter(Boolean).join(" · ")}
          >
            {#snippet leading()}<PeerAvatar
                name={device.alias}
                color={device.color}
                icon={device.avatarIcon}
              />{/snippet}
            {device.alias}
            {#snippet trailing()}{#if target === device}<Icon name="check" />{/if}{/snippet}
          </ListItem>
        {:else}
          <p role="status">
            {query.trim()
              ? "No matching devices online."
              : "Open LanDrop on another device to forward this message."}
          </p>
        {/each}
      </div>
    </div>
  {/if}
</Dialog>
