<!--
  Whether Tailscale is reachable, and on Windows the firewall rule that lets
  peers on the tailnet reach this device. Each state is said in words and
  marked by its icon, not by colour alone.
-->
<script lang="ts">
  import { onMount } from "svelte";
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import ListItem from "$lib/ui/ListItem.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { IS_MOBILE } from "$lib/platform/platform";
  import { errorCode } from "$lib/platform/bridge";
  import { refreshLanDiscovery } from "$lib/platform/lan";
  import { allowThroughFirewall, firewallStatus } from "$lib/platform/settings";
  import type { FirewallStatus } from "$lib/platform/types";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { notify } from "$lib/state/snackbar.svelte";
  import { errorText } from "$lib/utils/errors";

  const { devices } = getAppState();
  let firewall = $state<FirewallStatus | null>(null);
  let firewallBusy = $state(false);

  const connected = $derived(devices.tailscaleStatus?.state === "available");

  onMount(async () => {
    if (IS_MOBILE) return;
    try {
      firewall = await firewallStatus();
    } catch {
      // No firewall to manage on this platform: the row stays hidden.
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
      notify(
        errorCode(error) === "cancelled"
          ? "Windows permission was declined; nothing changed"
          : `Couldn't update the firewall: ${errorText(error)}`,
      );
    } finally {
      firewallBusy = false;
    }
  }
</script>

<SettingsSection>
  <ListItem
    lines={connected ? 2 : 3}
    supportingText={connected
      ? "Devices on your tailnet appear by themselves"
      : (devices.tailscaleStatus?.message ?? "Checking whether Tailscale is running")}
  >
    {#snippet leading()}
      <span class={connected ? "text-success" : undefined}>
        <Icon name={connected ? "vpn_lock" : devices.tailscaleStatus ? "vpn_key_off" : "vpn_key"} />
      </span>
    {/snippet}
    {devices.tailscaleStatus ? (connected ? "Connected" : "Not connected") : "Checking…"}
  </ListItem>
  {#if firewall?.supported}
    <ListItem
      lines={firewall.configured ? 2 : 3}
      supportingText={firewall.configured
        ? "Messages from your network and tailnet get through"
        : "Windows may block messages that come over Tailscale. Allow once on each PC."}
    >
      {#snippet leading()}
        <span class={firewall?.configured ? "text-success" : undefined}>
          <Icon name={firewall?.configured ? "verified_user" : "shield"} />
        </span>
      {/snippet}
      {firewall.configured ? "Firewall allows LanDrop" : "Firewall may block LanDrop"}
      {#snippet trailing()}
        {#if !firewall?.configured}
          <Button variant="tonal" onclick={fixFirewall} disabled={firewallBusy}>
            {firewallBusy ? "Waiting…" : "Allow"}
          </Button>
        {/if}
      {/snippet}
    </ListItem>
  {/if}
  {#snippet note()}
    <p>
      To chat across different internet connections, connect both devices to the same tailnet and
      keep LanDrop open on both. A device that comes online appears within about two minutes, or
      right away when you rescan.
    </p>
  {/snippet}
</SettingsSection>
