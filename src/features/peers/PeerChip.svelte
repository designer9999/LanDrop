<!--
  One device in the title bar's strip: its avatar, a presence mark and the
  number of unread messages. The chip of the open conversation is marked by a
  ring and by its avatar's shape; pressing it again opens the device's
  settings. A 40dp chip in a 48dp target.
-->
<script lang="ts">
  import type { DiscoveredDevice } from "$lib/state/model";
  import Badge from "$lib/ui/Badge.svelte";
  import { tooltip } from "$lib/ui/tooltip-state.svelte";
  import { peerRouteDescription } from "$lib/utils/peer-utils";
  import PeerAvatar from "./PeerAvatar.svelte";

  interface Props {
    device: DiscoveredDevice;
    selected: boolean;
    unread?: number;
    onclick: () => void;
  }

  let { device, selected, unread = 0, onclick }: Props = $props();

  const route = $derived(peerRouteDescription(device));
  const hint = $derived(selected ? `${device.alias} · device settings` : device.alias);
  const name = $derived(
    [
      device.alias,
      route,
      unread > 0 ? `${unread} unread` : "",
      selected ? "open; press for device settings" : "",
    ]
      .filter(Boolean)
      .join(", "),
  );
</script>

<button
  type="button"
  class="chip state-layer touch-target"
  class:chip-selected={selected}
  aria-label={name}
  aria-pressed={selected}
  {onclick}
  {@attach tooltip(() => hint)}
>
  {#if unread > 0}
    <Badge value={unread}>
      <PeerAvatar
        name={device.alias}
        color={device.color}
        icon={device.avatarIcon}
        size="bar"
        {selected}
        online={device.online}
      />
    </Badge>
  {:else}
    <PeerAvatar
      name={device.alias}
      color={device.color}
      icon={device.avatarIcon}
      size="bar"
      {selected}
      online={device.online}
    />
  {/if}
</button>

<style>
  .chip {
    --_size: var(--md-comp-icon-button-small-container-height);
    --state-layer-color: var(--md-sys-color-on-surface);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    box-sizing: border-box;
    inline-size: var(--_size);
    block-size: var(--_size);
    padding: 0;
    /* The ring of the open conversation; it is there, unseen, on every chip
       so that selecting one moves nothing. */
    border: var(--md-sys-measurement-space25) solid transparent;
    /* Fully rounded as half its side, a length the corner can morph from
       (never md.sys.shape.corner.full; see fullCornerPx in tokens.ts). */
    border-radius: calc(var(--_size) / 2);
    background-color: transparent;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition:
      border-color var(--app-motion-spring-fast-effects),
      border-radius var(--app-motion-spring-fast-spatial);
  }
  .chip-selected {
    border-color: var(--md-sys-color-primary);
    border-radius: var(--md-sys-shape-corner-large);
  }
  @media (prefers-reduced-motion: reduce) {
    .chip {
      transition: border-color var(--app-motion-spring-fast-effects);
    }
  }
</style>
