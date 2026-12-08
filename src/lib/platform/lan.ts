/** The LAN service: discovery control and everything that is sent to a peer. */
import { voiceMetaToWire } from "$lib/audio/voice";
import { invokeCommand } from "./bridge";
import { cleanupSendCache, prepareSendPaths, stagedSendPaths } from "./android";
import { IS_MOBILE } from "./platform";
import type {
  ChatEventPayload,
  PreparedSendPath,
  SendOptions,
  SendOutcome,
  StatusResponse,
} from "./types";

export async function getStatus(): Promise<StatusResponse> {
  return invokeCommand<StatusResponse>("get_status");
}

/** Start discovery (mDNS, LAN scan, Tailscale). Register every event listener first. */
export async function startLanService(): Promise<void> {
  return invokeCommand("start_lan_service");
}

export async function refreshLanDiscovery(): Promise<void> {
  return invokeCommand("refresh_lan_discovery");
}

export async function lanSendText(
  peerId: string,
  text: string,
  options: SendOptions = {},
): Promise<SendOutcome> {
  return invokeCommand<SendOutcome>("lan_send_text", {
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
 * from the picked path only on Android). `options.voice` marks the one audio
 * file as a voice note.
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
    return await invokeCommand<SendOutcome>("lan_send_files", {
      peerId,
      paths: prepared.map((file) => file.sendPath),
      peerIp: options.peerIp,
      messageId: options.messageId,
      replyTo: options.replyTo,
      replyPreview: options.replyPreview,
      voice: options.voice ? voiceMetaToWire(options.voice) : undefined,
    });
  } finally {
    // Always remove this batch's temporary Android copies, including after a failed send.
    if (IS_MOBILE) await cleanupSendCache(stagedSendPaths(prepared));
  }
}

export async function lanSendChatEvent(
  peerId: string,
  event: ChatEventPayload,
  peerIp?: string,
): Promise<SendOutcome> {
  return invokeCommand<SendOutcome>("lan_send_chat_event", { peerId, event, peerIp });
}

/** Cancel an in-flight file send; the pending lanSendFiles call rejects with code `cancelled`. */
export async function lanCancelTransfer(messageId: string): Promise<boolean> {
  return invokeCommand<boolean>("lan_cancel_transfer", { messageId });
}
