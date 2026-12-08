/**
 * Everything we send: the draft, retries, forwards, cancellation, and the
 * edits, deletions and reactions that follow a message. Each action shows in
 * the conversation at once; delivery is reported on the message as it settles.
 */
import type { ChatEventPayload, PreparedSendPath, SendOutcome } from "$lib/platform/types";
import type { AppState } from "$lib/state/app-state.svelte";
import type { DiscoveredDevice, MessageEntry, SelectedFile } from "$lib/state/model";
import { errorCode } from "$lib/platform/bridge";
import { errorText } from "$lib/utils/errors";
import { attachmentsFromSelection, voiceOf } from "./attachments";
import { sendFailureText } from "./delivery";
import { messagePreview } from "./message-reducers";
import type { ChatPorts } from "./ports";
import type { ProgressTracker } from "./progress-tracker.svelte";

export class Outbox {
  readonly #app: AppState;
  readonly #ports: ChatPorts;
  readonly #transfers: ProgressTracker;

  constructor(app: AppState, ports: ChatPorts, transfers: ProgressTracker) {
    this.#app = app;
    this.#ports = ports;
    this.#transfers = transfers;
  }

  // ── Sending ──

  /** Send (or apply the edit held in) the open conversation's draft. */
  async sendDraft(): Promise<void> {
    const app = this.#app;
    const device = app.activeDevice;
    if (!device) return;
    if (this.#ports.updateInProgress()) {
      this.#ports.notice("Wait for the app update to finish before sending.");
      return;
    }

    const draft = app.draft.value;
    if (draft.editingId) {
      // An edit is applied here first, so it also works while the peer is
      // offline; #sendEvent then says that it stayed on this device.
      const text = draft.text.trim();
      const editingId = draft.editingId;
      app.draft.stopEditing();
      if (text) await this.#editMessage(editingId, text);
      return;
    }

    if (!device.online) {
      this.#ports.notice(`${device.alias} is offline`);
      return;
    }

    const text = draft.text.trim();
    const files = [...draft.files];
    if (!text && files.length === 0) return;

    // Clear the composer immediately: the message now lives in the conversation.
    app.draft.text = "";
    app.drafts.removeSent(device.id, files);
    app.draft.setReplyTo(null);

    const quoted = app.messages.get(draft.replyTo);
    const message = app.messages.add({
      peerId: device.id,
      direction: "sent",
      text,
      attachments: attachmentsFromSelection(files),
      status: "sending",
      replyTo: draft.replyTo,
      replyPreview: quoted ? messagePreview(quoted).slice(0, 200) || undefined : undefined,
      sendPaths: files.length > 0 ? files.map((file) => file.path) : undefined,
    });
    await this.#deliver(message, device);
  }

  /**
   * Send a voice note straight from the recorder, as a reply when its
   * conversation's draft is replying. When it cannot go now (the device is
   * offline, an update is installing) it waits in the draft instead, so
   * nothing recorded is lost.
   */
  async sendVoiceNote(peerId: string, file: SelectedFile): Promise<void> {
    const app = this.#app;
    const device = app.devices.get(peerId);
    const blocked = this.#ports.updateInProgress()
      ? "Wait for the app update to finish before sending. Your voice message is in the draft."
      : !device?.online
        ? `${device?.alias ?? "This device"} is offline. Your voice message is in the draft.`
        : null;
    if (!device || blocked) {
      app.drafts.addFile(peerId, file.path, file.info, file.voice);
      this.#ports.notice(blocked ?? "Your voice message is in the draft.");
      return;
    }
    const replyTo = app.drafts.get(peerId).replyTo;
    if (replyTo) app.drafts.update(peerId, (draft) => ({ ...draft, replyTo: undefined }));
    const quoted = app.messages.get(replyTo);
    const message = app.messages.add({
      peerId,
      direction: "sent",
      text: "",
      attachments: attachmentsFromSelection([file]),
      status: "sending",
      replyTo,
      replyPreview: quoted ? messagePreview(quoted).slice(0, 200) || undefined : undefined,
      sendPaths: [file.path],
    });
    await this.#deliver(message, device);
  }

  /** Resend a failed message with the same ID so the peer merges rather than duplicates. */
  async retry(messageId: string): Promise<void> {
    const message = this.#app.messages.get(messageId);
    if (!message || message.direction !== "sent" || message.status !== "failed") return;
    const device = this.#app.devices.get(message.peerId);
    if (!device?.online) {
      this.#ports.notice(`${device?.alias ?? "This device"} is offline`);
      return;
    }
    this.#app.messages.setStatus(messageId, "sending");
    await this.#deliver(message, device);
  }

  /** Send a copy of a message (text and attachments) into another conversation. */
  async forward(messageId: string, toPeerId: string): Promise<void> {
    const source = this.#app.messages.get(messageId);
    const device = this.#app.devices.get(toPeerId);
    if (!source || source.deleted || !device) return;
    if (!device.online) {
      this.#ports.notice(`${device.alias} is offline`);
      return;
    }
    // Sent messages keep every original path; history attachments are capped at 100.
    const paths = source.sendPaths?.length
      ? source.sendPaths
      : (source.attachments ?? []).map((attachment) => attachment.path).filter(Boolean);
    const message = this.#app.messages.add({
      peerId: device.id,
      direction: "sent",
      text: source.text,
      attachments: source.attachments,
      status: "sending",
      sendPaths: paths.length > 0 ? paths : undefined,
    });
    this.#ports.notice(`Forwarding to ${device.alias}`);
    await this.#deliver(message, device);
  }

  async cancel(messageId: string): Promise<void> {
    const cancelled = await this.#ports.cancelTransfer(messageId).catch(() => false);
    if (!cancelled) this.#ports.notice("This transfer can no longer be cancelled");
  }

  async #deliver(message: MessageEntry, device: DiscoveredDevice): Promise<void> {
    const { messages, logs } = this.#app;
    const options = {
      peerIp: device.ip,
      messageId: message.id,
      replyTo: message.replyTo,
      replyPreview: message.replyPreview,
    };
    // A voice note (sent, retried or forwarded) carries its metadata.
    const voice = voiceOf(message);
    this.#transfers.sendStarted();
    const outcomes: SendOutcome[] = [];
    // Android sends from a private copy and keeps a durable one for history.
    let durable: PreparedSendPath[] = [];
    try {
      if (message.text) {
        outcomes.push(await this.#ports.sendText(device.id, message.text, options));
      }
      if (message.sendPaths?.length) {
        outcomes.push(
          await this.#ports.sendFiles(
            device.id,
            message.sendPaths,
            { ...options, voice },
            (files) => {
              durable = files.filter((file) => file.historyPath !== file.originalPath);
            },
          ),
        );
        // Sent: history now points at the durable copy.
        for (const file of durable) {
          messages.updateAttachmentPath(message.id, file.originalPath, file.historyPath);
        }
      }
      const delivered = outcomes.length > 0 && outcomes.every((o) => o.status === "delivered");
      if (!messages.get(message.id)?.deleted) {
        messages.setStatus(message.id, delivered ? "delivered" : "sent");
      }
    } catch (error) {
      const code = errorCode(error);
      const detail = sendFailureText(error);
      // Deleted for everyone while sending: the tombstone needs no retry state.
      if (messages.get(message.id)?.deleted) return;
      messages.setStatus(message.id, "failed", detail);
      if (code !== "cancelled") {
        this.#ports.notice(
          code === "delivery_unconfirmed"
            ? `${device.alias} didn't confirm your message. It may or may not have arrived.`
            : `Not delivered to ${device.alias}: ${detail}`,
        );
        logs.add("warn", `Send to ${device.alias} failed: ${detail}`);
      }
    } finally {
      this.#transfers.sendEnded(message.id);
      // A durable copy that no message ended up showing — the send failed, the
      // message was deleted meanwhile, or a forward already shows the
      // original's copy — would otherwise stay on disk for good.
      messages.releaseUnshown(durable.map((file) => file.historyPath));
    }
  }

  // ── Edits, deletions, reactions ──

  async #editMessage(messageId: string, text: string): Promise<void> {
    const message = this.#app.messages.get(messageId);
    if (!message || message.direction !== "sent" || message.deleted) return;
    if (message.text === text) return;
    this.#app.messages.editOwn(messageId, text);
    await this.#sendEvent(message.peerId, { kind: "edit", id: messageId, text }, "Edited");
  }

  async deleteForEveryone(messageId: string): Promise<void> {
    const message = this.#app.messages.get(messageId);
    if (!message || message.direction !== "sent") return;
    if (message.status === "sending") await this.cancel(messageId);
    this.#app.messages.deleteOwnForEveryone(messageId);
    await this.#sendEvent(message.peerId, { kind: "delete", id: messageId }, "Deleted");
  }

  deleteForMe(messageId: string) {
    const message = this.#app.messages.get(messageId);
    if (!message) return;
    if (message.status === "sending") void this.cancel(messageId);
    this.#app.messages.remove(messageId);
    this.#transfers.forget(messageId);
  }

  /** Set, change or (with the same emoji again) remove our reaction to a message. */
  async react(messageId: string, emoji: string | null): Promise<void> {
    const message = this.#app.messages.get(messageId);
    if (!message || message.deleted) return;
    const next = message.reactions?.mine === emoji ? null : emoji;
    this.#app.messages.react(messageId, next);
    const device = this.#app.devices.get(message.peerId);
    // Reactions are lightweight: skip quietly when the peer cannot receive them.
    // The backend answers "unsupported" for LanDrop 1.8 peers without sending anything.
    if (!device?.online) return;
    await this.#ports
      .sendChatEvent(device.id, { kind: "react", id: messageId, emoji: next }, device.ip)
      .catch(() => {});
  }

  /** Tell the peer about an edit or deletion; say so when it stays on this device. */
  async #sendEvent(peerId: string, event: ChatEventPayload, what: string): Promise<void> {
    const device = this.#app.devices.get(peerId);
    if (!device?.online) {
      this.#ports.notice(`${what} on this device only — ${device?.alias ?? "the peer"} is offline`);
      return;
    }
    try {
      const outcome = await this.#ports.sendChatEvent(peerId, event, device.ip);
      if (outcome.status === "unsupported") {
        this.#ports.notice(`${what} on this device only — ${device.alias} runs an older LanDrop`);
      }
    } catch (error) {
      this.#ports.notice(`${what} on this device only: ${errorText(error)}`);
    }
  }
}
