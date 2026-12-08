<!--
  The device strip of the compact title bar: every device that is reachable
  now, as a row of avatars to switch between. It scrolls sideways when there
  are more than fit, with a button at each end that has more behind it, and
  ends with the rescan button.
-->
<script lang="ts">
  import { onMount } from "svelte";
  import { refreshLanDiscovery } from "$lib/platform/lan";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { notify } from "$lib/state/snackbar.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import LoadingIndicator from "$lib/ui/LoadingIndicator.svelte";
  import { smoothScroll } from "$lib/ui/motion";
  import PeerChip from "./PeerChip.svelte";

  interface Props {
    onedit: (id: string) => void;
  }

  let { onedit }: Props = $props();

  const app = getAppState();
  const devices = $derived(app.devices.online);
  const unreadByPeer = $derived(
    new Map(app.conversations.map((conversation) => [conversation.device.id, conversation.unread])),
  );

  let scroller: HTMLDivElement | undefined = $state();
  let canScrollBack = $state(false);
  let canScrollOn = $state(false);

  function measure() {
    if (!scroller) return;
    canScrollBack = scroller.scrollLeft > 2;
    canScrollOn = scroller.scrollLeft < scroller.scrollWidth - scroller.clientWidth - 2;
  }

  function scrollBy(direction: number) {
    if (!scroller) return;
    scroller.scrollBy({ left: direction * scroller.clientWidth * 0.8, behavior: smoothScroll() });
  }

  onMount(() => {
    const observer = new ResizeObserver(measure);
    if (scroller) observer.observe(scroller);
    return () => observer.disconnect();
  });

  $effect(() => {
    // Re-measure whenever the row changes length.
    if (devices.length === 0) {
      canScrollBack = false;
      canScrollOn = false;
      return;
    }
    const frame = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(frame);
  });

  let refreshing = $state(false);
  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      await refreshLanDiscovery();
      app.devices.discoveryError = "";
    } catch (error) {
      app.devices.discoveryError =
        "Device scan failed. Try again or check the debug log in Settings.";
      app.logs.add("error", `Discovery refresh failed: ${error}`);
      notify(app.devices.discoveryError);
    } finally {
      refreshing = false;
    }
  }
</script>

<div class="strip" data-no-drag>
  {#if canScrollBack}
    <IconButton size="xsmall" width="narrow" title="Earlier devices" onclick={() => scrollBy(-1)}>
      <Icon name="chevron_left" size={20} />
    </IconButton>
  {/if}

  {#if devices.length > 0}
    <div
      bind:this={scroller}
      class="strip-row"
      role="toolbar"
      aria-label="Devices online"
      onscroll={measure}
    >
      {#each devices as device (device.id)}
        <PeerChip
          {device}
          selected={device.id === app.activeDeviceId}
          unread={unreadByPeer.get(device.id) ?? 0}
          onclick={() => {
            if (device.id === app.activeDeviceId) onedit(device.id);
            else app.setActiveDevice(device.id);
          }}
        />
      {/each}
    </div>
  {:else}
    <div class="strip-empty type-body-small" role="status">
      {app.devices.discoveryError ? "Can't look for devices" : "Looking for devices…"}
    </div>
  {/if}

  {#if canScrollOn}
    <IconButton size="xsmall" width="narrow" title="More devices" onclick={() => scrollBy(1)}>
      <Icon name="chevron_right" size={20} />
    </IconButton>
  {/if}

  {#if refreshing}
    <span class="strip-busy"><LoadingIndicator size={24} aria-label="Looking for devices" /></span>
  {:else}
    <IconButton title="Rescan for devices" onclick={refresh}>
      <Icon name="refresh" />
    </IconButton>
  {/if}
</div>

<style>
  .strip {
    display: flex;
    align-items: center;
    min-inline-size: 0;
  }
  .strip-row {
    display: flex;
    align-items: center;
    gap: var(--md-sys-measurement-space50);
    min-inline-size: 0;
    /* Room for the chips' rings, badges and focus indicators inside the clip. */
    padding: var(--md-sys-measurement-space50);
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
  }
  .strip-row::-webkit-scrollbar {
    display: none;
  }
  .strip-empty {
    padding-inline: var(--md-sys-measurement-space100);
    color: var(--md-sys-color-on-surface-variant);
    white-space: nowrap;
  }
  /* The loading indicator stands where the rescan button was, in its box. */
  .strip-busy {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    inline-size: var(--md-comp-icon-button-small-container-height);
    block-size: var(--md-comp-icon-button-small-container-height);
  }
</style>
