/** The conversation list: who is listed, in what order, with how many unread messages. */
import type { Conversation, DiscoveredDevice, MessageEntry } from "$lib/state/model";

/**
 * Every device that is online or has history, most recent activity first.
 * `openPeerId` is the conversation on screen, which never shows as unread.
 * One pass over the messages, however many devices there are.
 */
export function buildConversations(
  devices: readonly DiscoveredDevice[],
  messages: readonly MessageEntry[],
  lastReadAt: Readonly<Record<string, string>>,
  openPeerId: string | null = null,
): Conversation[] {
  const lastByPeer = new Map<string, MessageEntry>();
  const unreadByPeer = new Map<string, number>();
  for (const message of messages) {
    lastByPeer.set(message.peerId, message);
    if (message.direction !== "received" || message.deleted) continue;
    const readAt = lastReadAt[message.peerId];
    if (!readAt || message.timestamp > readAt) {
      unreadByPeer.set(message.peerId, (unreadByPeer.get(message.peerId) ?? 0) + 1);
    }
  }
  return devices
    .filter((device) => device.online || lastByPeer.has(device.id))
    .map((device) => ({
      device,
      last: lastByPeer.get(device.id),
      unread: device.id === openPeerId ? 0 : (unreadByPeer.get(device.id) ?? 0),
    }))
    .sort((a, b) => {
      const at = a.last?.timestamp ?? "";
      const bt = b.last?.timestamp ?? "";
      if (at !== bt) return bt.localeCompare(at);
      return Number(b.device.online) - Number(a.device.online);
    });
}
