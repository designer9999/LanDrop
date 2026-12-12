/** Settings the backend owns: receive folders, this device's name and identity, the firewall rule. */
import { invokeCommand } from "./bridge";
import type { DeviceIdentity, FirewallStatus, ReceiveFolderSettings } from "./types";

export async function getReceiveFolderSettings(): Promise<ReceiveFolderSettings> {
  return invokeCommand<ReceiveFolderSettings>("get_receive_folder_settings");
}

export async function setDefaultOutFolder(folder: string): Promise<void> {
  return invokeCommand("set_default_out_folder", { folder });
}

export async function setPeerOutFolder(peerId: string, folder: string): Promise<void> {
  return invokeCommand("set_peer_out_folder", { peerId, folder });
}

/** Called only by the existing Forget device action. */
export async function forgetPeerKey(peerId: string): Promise<void> {
  return invokeCommand("forget_peer_key", { peerId });
}

export async function setReceiveSortByDate(enabled: boolean): Promise<void> {
  return invokeCommand("set_receive_sort_by_date", { enabled });
}

export async function getDeviceIdentity(): Promise<DeviceIdentity> {
  return invokeCommand<DeviceIdentity>("get_device_identity");
}

/** Resolves with the name as the backend applied it. */
export async function setDeviceAlias(alias: string): Promise<string> {
  return invokeCommand<string>("set_device_alias", { alias });
}

/** Whether LanDrop's LAN + Tailscale inbound firewall rule exists (Windows). */
export async function firewallStatus(): Promise<FirewallStatus> {
  return invokeCommand<FirewallStatus>("firewall_status");
}

/** Ask Windows (UAC prompt) to allow LanDrop on LAN and Tailscale. Rejects with code `cancelled` when the prompt is declined. */
export async function allowThroughFirewall(): Promise<void> {
  return invokeCommand("allow_through_firewall");
}
