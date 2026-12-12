/**
 * What discovery has found: the peers on the LAN and tailnet (and those
 * remembered with their history), this machine's address, and whether
 * discovery itself is healthy.
 */
import type { DiscoveredPeer, TailscaleStatus } from "$lib/platform/types";
import { PEER_COLORS, placeholderDevice } from "./model";
import type { DiscoveredDevice } from "./model";

export class DevicesState {
  /** Every known device: reachable now, or kept for its conversation. */
  all = $state.raw<readonly DiscoveredDevice[]>([]);
  readonly online = $derived(this.all.filter((device) => device.online));

  identity = $state.raw<{ id: string; alias: string } | null>(null);
  scanning = $state(false);
  localIp = $state("...");
  tailscaleStatus = $state<TailscaleStatus | null>(null);
  /** Why no device can be found right now ("" while discovery is working). */
  discoveryError = $state("");

  /**
   * Display copy of the per-device receive folders. Rust owns them
   * (receive_folders.json); this mirrors what was last read or set so a device
   * that is discovered again shows the current folder, not a stale one.
   */
  #peerFolders: Record<string, string> = {};

  get(id: string | null | undefined): DiscoveredDevice | undefined {
    return id ? this.all.find((device) => device.id === id) : undefined;
  }

  /** Merge routes by persistent identity, retaining history and device preferences. */
  upsert(peer: Omit<DiscoveredPeer, "port">) {
    const routes = {
      network: peer.network,
      lanIp: peer.lan_ip ?? undefined,
      tailscaleIp: peer.tailscale_ip ?? undefined,
      caps: Array.isArray(peer.caps) ? peer.caps : undefined,
    };
    const seen = {
      ...routes,
      alias: peer.alias,
      deviceType: peer.device_type,
      ip: peer.ip,
      online: true,
      outFolder: this.#peerFolders[peer.id] || undefined,
    };
    if (this.get(peer.id)) {
      // Known device: its color and avatar are the user's choice and stay.
      this.all = this.all.map((device) =>
        device.id === peer.id ? { ...device, ...seen } : device,
      );
    } else {
      this.all = [...this.all, { id: peer.id, color: this.#nextColor(), ...seen }];
    }
  }

  /**
   * Make sure a peer that is sending to us is listed, even when discovery has
   * not announced it. Returns true when a placeholder had to be added.
   */
  ensure(peerId: string): boolean {
    if (this.get(peerId)) return false;
    this.all = [...this.all, placeholderDevice(peerId, this.#nextColor())];
    return true;
  }

  /** Discovery reports the device left. It stays listed, offline, with its history. */
  markOffline(id: string) {
    this.all = this.all.map((device) => (device.id === id ? { ...device, online: false } : device));
  }

  updateSettings(
    id: string,
    updates: Partial<Pick<DiscoveredDevice, "color" | "avatarIcon" | "outFolder">>,
  ) {
    if ("outFolder" in updates) this.#rememberPeerFolder(id, updates.outFolder);
    this.all = this.all.map((device) => (device.id === id ? { ...device, ...updates } : device));
  }

  /** Take the per-device folders Rust has saved and show them on the listed devices. */
  setPeerFolders(folders: Record<string, string>) {
    this.#peerFolders = { ...folders };
    this.all = this.all.map((device) => {
      const outFolder = folders[device.id] || undefined;
      return device.outFolder === outFolder ? device : { ...device, outFolder };
    });
  }

  remove(id: string) {
    this.all = this.all.filter((device) => device.id !== id);
  }

  /** Replace the list with the devices of a saved snapshot (none of them online yet). */
  restore(devices: DiscoveredDevice[]) {
    this.all = devices;
  }

  #nextColor(): number {
    return this.all.length % PEER_COLORS.length;
  }

  #rememberPeerFolder(id: string, folder: string | undefined) {
    const { [id]: _previous, ...rest } = this.#peerFolders;
    this.#peerFolders = folder ? { ...rest, [id]: folder } : rest;
  }
}
