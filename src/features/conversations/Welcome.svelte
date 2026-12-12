<script lang="ts">
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import LoadingIndicator from "$lib/ui/LoadingIndicator.svelte";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { rescanDevices } from "../peers/discovery";
  import TrustNotice from "../common/TrustNotice.svelte";

  let { ondevice }: { ondevice: () => void } = $props();
  const app = getAppState();
  const devices = app.devices;
  const problem = $derived(devices.discoveryError);
</script>

<div class="flex flex-1 overflow-y-auto p-4">
  <section
    class="m-auto w-full max-w-(--app-notice-max-width) flex flex-col gap-4 items-center enter-rise text-center"
  >
    {#if !problem}
      <div class="flex gap-3 items-center text-primary" aria-hidden="true">
        <span class="device bg-secondary-container text-on-secondary-container">
          <Icon name="laptop" size={40} />
        </span>
        <Icon name="more_horiz" />
        <span class="grid place-items-center size-14 bg-primary text-on-primary rounded-full">
          <Icon name="swap_horiz" size={32} />
        </span>
        <Icon name="more_horiz" />
        <span class="device bg-tertiary-container text-on-tertiary-container">
          <Icon name="smartphone" size={40} />
        </span>
      </div>
    {/if}
    <div class="flex flex-col items-center gap-2" role="status">
      {#if problem}<span class="text-error"><Icon name="wifi_off" size={40} /></span>{/if}
      <h2 class="type-headline-small">{problem ? "Discovery is off" : "Connect your devices"}</h2>
      <p class="type-body-large text-on-surface-variant max-w-(--app-notice-text-max-width)">
        {problem ||
          "Open LanDrop on another device on the same Wi‑Fi, local network or Tailscale network."}
      </p>
    </div>

    <div class="segmented-list w-full text-start">
      <button
        type="button"
        class="flex items-center gap-3 bg-surface-container p-4 state-layer cursor-pointer text-start focus-ring-inner rounded-extra-small"
        onclick={ondevice}
      >
        <Icon name="devices" />
        <span class="flex flex-1 flex-col min-w-0">
          <span class="type-body-small text-on-surface-variant">This device</span>
          <span class="type-title-medium truncate">
            {devices.identity?.alias || devices.localIp}
          </span>
        </span>
        <Icon name="edit" size={20} />
      </button>
      <div class="flex items-center gap-3 bg-surface-container p-4 rounded-extra-small">
        {#if devices.scanning}<LoadingIndicator size={24} aria-label="Scanning" />
        {:else}<span class={problem ? "text-error" : "text-primary"}>
            <Icon name={problem ? "error" : "radar"} />
          </span>{/if}
        <div class="flex-1 min-w-0" role="status">
          <p class="type-title-small">
            {problem
              ? "Discovery unavailable"
              : devices.scanning
                ? "Scanning…"
                : "Looking for devices"}
          </p>
          <p class="type-body-small text-on-surface-variant">
            {problem
              ? "Check the log in Settings."
              : devices.tailscaleStatus?.message || "Devices appear automatically."}
          </p>
        </div>
        <Button disabled={devices.scanning} onclick={() => void rescanDevices(app)}>
          {problem ? "Try again" : "Rescan"}
        </Button>
      </div>
    </div>
    <div class="px-3"><TrustNotice /></div>
    <details class="text-on-surface-variant type-body-medium">
      <summary class="cursor-pointer p-3 type-label-large text-primary">
        Can't find a device?
      </summary>
      Make sure both devices are awake and running LanDrop. Guest Wi-Fi can isolate devices. Try a private
      network, or check Tailscale in Settings.
    </details>
  </section>
</div>

<style>
  .device {
    display: grid;
    place-items: center;
    width: var(--md-sys-measurement-space900);
    aspect-ratio: 1;
    border-radius: var(--md-sys-shape-corner-extra-large);
  }
</style>
