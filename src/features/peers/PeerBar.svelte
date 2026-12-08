<!--
  Peer bar — horizontal scrollable chip row of auto-discovered devices
-->
<script lang="ts">
  import { getAppState } from "$lib/state/app-state.svelte";
  import { notify } from "$lib/state/snackbar.svelte";
  import { refreshLanDiscovery } from "$lib/platform/lan";
  import Icon from "$lib/ui/Icon.svelte";
  import PeerChip from "./PeerChip.svelte";
  import { onMount } from "svelte";

  interface Props {
    onedit: (id: string) => void;
  }

  let { onedit }: Props = $props();

  const app = getAppState();
  const visibleDevices = $derived(app.devices.online);

  let scrollEl: HTMLDivElement | undefined = $state();
  let canScrollLeft = $state(false);
  let canScrollRight = $state(false);

  function checkScroll() {
    if (!scrollEl) return;
    canScrollLeft = scrollEl.scrollLeft > 2;
    canScrollRight = scrollEl.scrollLeft < scrollEl.scrollWidth - scrollEl.clientWidth - 2;
  }

  function scrollBy(dir: number) {
    scrollEl?.scrollBy({ left: dir * 120, behavior: "smooth" });
  }

  onMount(() => {
    const observer = new ResizeObserver(checkScroll);
    if (scrollEl) observer.observe(scrollEl);
    return () => observer.disconnect();
  });

  $effect(() => {
    // Re-measure the scroll affordances whenever the chip row changes length.
    if (visibleDevices.length === 0) {
      canScrollLeft = false;
      canScrollRight = false;
      return;
    }
    const frame = requestAnimationFrame(checkScroll);
    return () => cancelAnimationFrame(frame);
  });

  let refreshing = $state(false);
  async function handleRefresh() {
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

<div class="peer-bar-outer">
  {#if canScrollLeft}
    <button
      class="scroll-arrow scroll-arrow-left"
      aria-label="Scroll devices left"
      onclick={() => scrollBy(-1)}
    >
      <Icon name="chevron_left" size={18} />
    </button>
  {/if}

  <div bind:this={scrollEl} class="peer-bar" onscroll={checkScroll}>
    {#each visibleDevices as device (device.id)}
      <PeerChip
        {device}
        selected={device.id === app.activeDeviceId}
        onclick={() => {
          if (device.id === app.activeDeviceId) {
            onedit(device.id);
          } else {
            app.setActiveDevice(device.id);
          }
        }}
      />
    {/each}

    {#if visibleDevices.length === 0}
      <div class="discovering" role="status">
        <Icon name="radar" size={16} />
        <span>
          {app.devices.discoveryError ? "Discovery unavailable" : "Searching for devices..."}
        </span>
      </div>
    {/if}
  </div>

  {#if canScrollRight}
    <button
      class="scroll-arrow scroll-arrow-right"
      aria-label="Scroll devices right"
      onclick={() => scrollBy(1)}
    >
      <Icon name="chevron_right" size={18} />
    </button>
  {/if}

  <button
    class="refresh-btn"
    class:refreshing
    onclick={handleRefresh}
    title="Rescan for devices"
    aria-label="Rescan LAN and Tailscale devices"
    disabled={refreshing}
  >
    <Icon name="refresh" size={16} />
  </button>
</div>

<style>
  .peer-bar-outer {
    position: relative;
    width: 100%;
    overflow: hidden;
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .refresh-btn {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
    cursor: pointer;
    transition: background var(--md-spring-fast-effects-dur) var(--md-spring-fast-effects);
  }
  .refresh-btn:hover {
    background: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
  }
  .refresh-btn.refreshing {
    animation: spin 0.8s linear infinite;
    color: var(--md-sys-color-primary);
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .peer-bar {
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 2px;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    scroll-behavior: smooth;
  }
  .peer-bar::-webkit-scrollbar {
    display: none;
  }
  .scroll-arrow {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 32px;
    z-index: 2;
    display: flex;
    align-items: center;
    justify-content: center;
    border: none;
    cursor: pointer;
    color: var(--md-sys-color-on-surface);
    animation: fade-in var(--md-spring-fast-effects-dur) var(--md-spring-fast-effects) both;
  }
  .scroll-arrow-left {
    left: 0;
    background: linear-gradient(to right, var(--md-sys-color-surface) 60%, transparent);
    padding-right: 8px;
  }
  .scroll-arrow-right {
    right: 32px;
    background: linear-gradient(to left, var(--md-sys-color-surface) 60%, transparent);
    padding-left: 8px;
  }
  .discovering {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px;
    font-size: 12px;
    color: var(--md-sys-color-on-surface-variant);
    white-space: nowrap;
    opacity: 0.7;
  }
  @keyframes fade-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }
</style>
