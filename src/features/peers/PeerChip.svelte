<!-- One-click switch to another online device. -->
<script lang="ts">
  import type { DiscoveredDevice } from "$lib/state/model";
  import Badge from "$lib/ui/Badge.svelte";
  import { tooltip } from "$lib/ui/tooltip-state.svelte";
  import { peerRouteDescription } from "$lib/utils/peer-utils";
  import PeerAvatar from "./PeerAvatar.svelte";

  interface Props {
    device: DiscoveredDevice;
    unread?: number;
    onclick: () => void;
  }

  let { device, unread = 0, onclick }: Props = $props();

  const route = $derived(peerRouteDescription(device));
  const name = $derived(
    [device.alias, route, unread > 0 ? `${unread} unread` : ""].filter(Boolean).join(", "),
  );
</script>

<button
  type="button"
  class="size-10 rounded-full state-layer touch-target grid place-items-center cursor-pointer"
  aria-label={name}
  {onclick}
  {@attach tooltip(() => device.alias)}
>
  {#snippet avatar()}
    <PeerAvatar
      name={device.alias}
      color={device.color}
      icon={device.avatarIcon}
      size="bar"
      online
    />
  {/snippet}
  {#if unread}
    <Badge value={unread}>{@render avatar()}</Badge>
  {:else}
    {@render avatar()}
  {/if}
</button>
