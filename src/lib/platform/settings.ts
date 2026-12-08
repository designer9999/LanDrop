/** Settings the backend owns: receive folders, this device's name and identity, the firewall rule. */
import { invoke } from "@tauri-apps/api/core";
import type { DeviceIdentity, FirewallStatus, ReceiveFolderSettings } from "./types";

export async function getReceiveFolderSettings(): Promise<ReceiveFolderSettings> {
  return invoke<ReceiveFolderSettings>("get_receive_folder_settings");
}

export async function setDefaultOutFolder(folder: string): Promise<void> {
  return invoke("set_default_out_folder", { folder });
}

export async function setPeerOutFolder(peerId: string, folder: string): Promise<void> {
  return invoke("set_peer_out_folder", { peerId, folder });
}

export async function setReceiveSortByDate(enabled: boolean): Promise<void> {
  return invoke("set_receive_sort_by_date", { enabled });
}

export async function getDeviceIdentity(): Promise<DeviceIdentity> {
  return invoke<DeviceIdentity>("get_device_identity");
}

/** Resolves with the name as the backend applied it. */
export async function setDeviceAlias(alias: string): Promise<string> {
  return invoke<string>("set_device_alias", { alias });
}

/** Whether LanDrop's LAN + Tailscale inbound firewall rule exists (Windows). */
export async function firewallStatus(): Promise<FirewallStatus> {
  return invoke<FirewallStatus>("firewall_status");
}

/** Ask Windows (UAC prompt) to allow LanDrop on LAN and Tailscale. Rejects with "cancelled". */
export async function allowThroughFirewall(): Promise<void> {
  return invoke("allow_through_firewall");
}
