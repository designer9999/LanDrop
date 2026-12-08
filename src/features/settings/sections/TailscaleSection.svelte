<!--
  Whether Tailscale is reachable, and on Windows the firewall rule that lets
  peers on the tailnet reach this device.
-->
<script lang="ts">
  import { onMount } from "svelte";
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { refreshLanDiscovery } from "$lib/platform/lan";
  import { allowThroughFirewall, firewallStatus } from "$lib/platform/settings";
  import type { FirewallStatus } from "$lib/platform/types";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { notify } from "$lib/state/snackbar.svelte";

  const { devices } = getAppState();
  let firewall = $state<FirewallStatus | null>(null);
  let firewallBusy = $state(false);

  onMount(async () => {
    try {
      firewall = await firewallStatus();
    } catch {
      // No firewall to manage on this platform: the panel stays hidden.
    }
  });

  async function fixFirewall() {
    firewallBusy = true;
    try {
      await allowThroughFirewall();
      firewall = await firewallStatus();
      notify("LanDrop is allowed on your network and Tailscale");
      await refreshLanDiscovery().catch(() => {});
    } catch (error) {
      const message = String(error);
      notify(
        message === "cancelled"
          ? "Windows permission was declined; nothing changed"
          : `Couldn't update the firewall: ${message}`,
      );
    } finally {
      firewallBusy = false;
    }
  }
</script>

<SettingsSection icon="vpn_lock" title="Tailscale">
  <div class="flex items-center gap-2 mt-3 text-sm">
    <span
      class="ts-dot"
      class:ts-dot-on={devices.tailscaleStatus?.state === "available"}
      aria-hidden="true"
    ></span>
    <span class="text-on-surface">
      {devices.tailscaleStatus?.state === "available"
        ? "Connected — colleagues on your tailnet appear automatically"
        : (devices.tailscaleStatus?.message ?? "Checking Tailscale…")}
    </span>
  </div>
  <p class="text-xs text-on-surface-variant mt-2">
    To chat from different internet connections, both computers need Tailscale connected to the same
    tailnet and LanDrop open. A colleague who comes online appears within about two minutes — or
    press Rescan.
  </p>
  {#if firewall?.supported}
    <div class="flex items-center justify-between gap-3 mt-3 p-3 rounded-xl bg-surface-container">
      <div class="min-w-0">
        <div class="text-sm text-on-surface">
          {firewall.configured
            ? "Firewall allows LanDrop"
            : "Allow LanDrop through Windows Firewall"}
        </div>
        <div class="text-xs text-on-surface-variant">
          {firewall.configured
            ? "Incoming messages from your LAN and Tailscale are allowed."
            : "Windows often treats Tailscale as a public network and blocks incoming messages. Do this once on each PC."}
        </div>
      </div>
      {#if !firewall.configured}
        <Button onclick={fixFirewall} disabled={firewallBusy}>
          {firewallBusy ? "Waiting…" : "Allow"}
        </Button>
      {:else}
        <span class="text-primary"><Icon name="check_circle" size={22} /></span>
      {/if}
    </div>
  {/if}
</SettingsSection>

<style>
  .ts-dot {
    width: 10px;
    height: 10px;
    flex-shrink: 0;
    border-radius: 50%;
    background: var(--md-sys-color-outline);
  }
  .ts-dot-on {
    background: #2e9e5b;
  }
</style>
