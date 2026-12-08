/** Typed subscriptions to the events the backend emits. Each resolves with its unlisten function. */
import { listen } from "@tauri-apps/api/event";
import type {
  ChatEventPayload,
  ChatEventReceived,
  DiscoveredPeer,
  FilesReceivedEvent,
  TailscaleStatus,
  TextReceivedEvent,
  TransferProgress,
  UnlistenFn,
} from "./types";

export async function onLanLog(cb: (level: string, text: string) => void): Promise<UnlistenFn> {
  return listen<{ level: string; text: string }>("lan_log", (e) =>
    cb(e.payload.level, e.payload.text),
  );
}

export async function onLanPeerDiscovered(cb: (peer: DiscoveredPeer) => void): Promise<UnlistenFn> {
  return listen<DiscoveredPeer>("lan_peer_discovered", (e) => cb(e.payload));
}

export async function onLanPeerLost(cb: (peerId: string) => void): Promise<UnlistenFn> {
  return listen<{ id: string }>("lan_peer_lost", (e) => cb(e.payload.id));
}

export async function onTailscaleStatus(
  cb: (status: TailscaleStatus) => void,
): Promise<UnlistenFn> {
  return listen<TailscaleStatus>("tailscale_status", (event) => cb(event.payload));
}

export async function onLanTextReceived(
  cb: (event: TextReceivedEvent) => void,
): Promise<UnlistenFn> {
  return listen<TextReceivedEvent>("lan_text_received", (e) => cb(e.payload));
}

export async function onLanFilesReceived(
  cb: (event: FilesReceivedEvent) => void,
): Promise<UnlistenFn> {
  return listen<FilesReceivedEvent>("lan_files_received", (e) => cb(e.payload));
}

/** Edits, deletions and reactions; an event of an unknown kind is dropped. */
export async function onLanChatEvent(cb: (event: ChatEventReceived) => void): Promise<UnlistenFn> {
  return listen<{
    peer_id: string;
    kind: ChatEventPayload["kind"];
    id: string;
    text?: string | null;
    emoji?: string | null;
  }>("lan_chat_event", (e) => {
    const { peer_id, kind, id } = e.payload;
    if (kind === "edit") cb({ peer_id, kind, id, text: e.payload.text ?? "" });
    else if (kind === "delete") cb({ peer_id, kind, id });
    else if (kind === "react") cb({ peer_id, kind, id, emoji: e.payload.emoji ?? null });
  });
}

export async function onTransferProgress(
  cb: (progress: TransferProgress) => void,
): Promise<UnlistenFn> {
  return listen<TransferProgress>("lan_transfer_progress", (e) => cb(e.payload));
}
