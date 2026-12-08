/** The LAN service: discovery control and everything that is sent to a peer. */
import { invoke } from "@tauri-apps/api/core";
import { cleanupSendCache, prepareSendPaths } from "./android";
import { IS_MOBILE } from "./platform";
import type {
  ChatEventPayload,
  PreparedSendPath,
  SendOptions,
  SendOutcome,
  StatusResponse,
} from "./types";

export async function getStatus(): Promise<StatusResponse> {
  return invoke<StatusResponse>("get_status");
}

/** Start discovery (mDNS, LAN scan, Tailscale). Register every event listener first. */
export async function startLanService(): Promise<void> {
  return invoke("start_lan_service");
}

export async function refreshLanDiscovery(): Promise<void> {
  return invoke("refresh_lan_discovery");
}

export async function lanSendText(
  peerId: string,
  text: string,
  options: SendOptions = {},
): Promise<SendOutcome> {
  return invoke<SendOutcome>("lan_send_text", {
    peerId,
    text,
    peerIp: options.peerIp,
    messageId: options.messageId,
    replyTo: options.replyTo,
    replyPreview: options.replyPreview,
  });
}

/**
 * Send files or folders. `onPrepared` is told, before anything is sent, which
 * path each file is sent from and which copy history should keep (they differ
 * from the picked path only on Android).
 */
export async function lanSendFiles(
  peerId: string,
  paths: string[],
  options: SendOptions = {},
  onPrepared?: (files: PreparedSendPath[]) => void,
): Promise<SendOutcome> {
  // On Android, resolve content:// URIs to real files before sending
  const prepared = IS_MOBILE
    ? await prepareSendPaths(paths)
    : paths.map((path) => ({ originalPath: path, sendPath: path, historyPath: path }));
  onPrepared?.(prepared);

  try {
    return await invoke<SendOutcome>("lan_send_files", {
      peerId,
      paths: prepared.map((file) => file.sendPath),
      peerIp: options.peerIp,
      messageId: options.messageId,
      replyTo: options.replyTo,
      replyPreview: options.replyPreview,
    });
  } finally {
    // Always remove temporary Android send copies, including after failed sends.
    if (IS_MOBILE) await cleanupSendCache();
  }
}

export async function lanSendChatEvent(
  peerId: string,
  event: ChatEventPayload,
  peerIp?: string,
): Promise<SendOutcome> {
  return invoke<SendOutcome>("lan_send_chat_event", { peerId, event, peerIp });
}

/** Cancel an in-flight file send; the pending lanSendFiles call rejects with "cancelled". */
export async function lanCancelTransfer(messageId: string): Promise<boolean> {
  return invoke<boolean>("lan_cancel_transfer", { messageId });
}
