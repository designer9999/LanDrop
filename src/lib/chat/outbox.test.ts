import { describe, expect, it, vi } from "vitest";
import { BridgeError } from "$lib/platform/bridge";
import type { PreparedSendPath, SendOutcome } from "$lib/platform/types";
import { deferred, laptop, phone, setupChat } from "./testing";

/** What the backend rejects a cancelled send with. */
const CANCELLED = new BridgeError("cancelled", "cancelled");

const report = { name: "report.pdf", size_bytes: 2048, type: ".pdf" } as const;
const REPORT = "C:\\docs\\report.pdf";

describe("sending the draft", () => {
  it("sends text and marks it delivered once the peer confirms", async () => {
    const { app, controller, ports } = setupChat();
    app.draft.text = "  hello there  ";

    await controller.sendDraft();

    const [message] = app.messages.all;
    expect(message).toMatchObject({
      peerId: laptop.id,
      direction: "sent",
      text: "hello there",
      status: "delivered",
    });
    expect(ports.sendText).toHaveBeenCalledExactlyOnceWith(laptop.id, "hello there", {
      peerIp: laptop.ip,
      messageId: message.id,
      replyTo: undefined,
      replyPreview: undefined,
    });
    expect(ports.sendFiles).not.toHaveBeenCalled();
    expect(app.draft.text).toBe("");
  });

  it("sends files on their own, without an empty text", async () => {
    const { app, controller, ports } = setupChat();
    app.drafts.addFile(app.activeDeviceId, REPORT, report);

    await controller.sendDraft();

    const [message] = app.messages.all;
    expect(message).toMatchObject({ text: "", status: "delivered", sendPaths: [REPORT] });
    expect(message.attachments).toEqual([
      { name: "report.pdf", path: REPORT, size: "2.0 KB", type: "file" },
    ]);
    expect(ports.sendText).not.toHaveBeenCalled();
    expect(ports.sendFiles).toHaveBeenCalledExactlyOnceWith(
      laptop.id,
      [REPORT],
      expect.objectContaining({ messageId: message.id, peerIp: laptop.ip }),
      expect.any(Function),
    );
    expect(app.draft.files).toEqual([]);
  });

  it("sends a caption and its files as one message, text first", async () => {
    const { app, controller, ports } = setupChat();
    app.draft.text = "the report";
    app.drafts.addFile(app.activeDeviceId, REPORT, report);

    await controller.sendDraft();

    expect(app.messages.all).toHaveLength(1);
    const [message] = app.messages.all;
    expect(message).toMatchObject({ text: "the report", status: "delivered" });
    expect(ports.sendText.mock.calls[0][2].messageId).toBe(message.id);
    expect(ports.sendFiles.mock.calls[0][2].messageId).toBe(message.id);
    expect(ports.sendText.mock.invocationCallOrder[0]).toBeLessThan(
      ports.sendFiles.mock.invocationCallOrder[0],
    );
  });

  it("carries the reply it answers, with a preview for a peer that lacks the original", async () => {
    const { app, controller, ports } = setupChat();
    app.messages.receiveText({ peerId: laptop.id, text: "lunch at one?", id: "q1" });
    app.draft.setReplyTo("q1");
    app.draft.text = "yes";

    await controller.sendDraft();

    expect(ports.sendText.mock.calls[0][2]).toMatchObject({
      replyTo: "q1",
      replyPreview: "lunch at one?",
    });
    expect(app.messages.all[1]).toMatchObject({ replyTo: "q1", replyPreview: "lunch at one?" });
    expect(app.draft.replyingTo).toBeNull();
  });

  it("quotes a long message with a preview that never ends in half a character", async () => {
    // Cut inside the emoji, the preview would hold a lone surrogate, which
    // the backend's JSON parser refuses: the send and every history write fail.
    const { app, controller, ports } = setupChat();
    app.messages.receiveText({
      peerId: laptop.id,
      text: `${"a".repeat(199)}😀 and more`,
      id: "q1",
    });
    app.draft.setReplyTo("q1");
    app.draft.text = "yes";

    await controller.sendDraft();

    const preview = ports.sendText.mock.calls[0][2].replyPreview ?? "";
    expect(preview).toBe("a".repeat(199));
    expect(preview.isWellFormed()).toBe(true);
    expect(app.messages.all[1].replyPreview).toBe(preview);
  });

  it("does nothing for an empty draft", async () => {
    const { app, controller, ports } = setupChat();
    app.draft.text = "   ";
    await controller.sendDraft();
    expect(app.messages.all).toEqual([]);
    expect(ports.sendText).not.toHaveBeenCalled();
  });

  it("shows the message as sending, and the app as busy, until the send settles", async () => {
    const { app, controller, ports } = setupChat();
    const sending = deferred<SendOutcome>();
    ports.sendText.mockReturnValueOnce(sending.promise);
    app.draft.text = "on its way";

    const done = controller.sendDraft();
    expect(app.messages.all[0].status).toBe("sending");
    expect(controller.transfers.busy).toBe(true);

    sending.resolve({ status: "delivered" });
    await done;
    expect(app.messages.all[0].status).toBe("delivered");
    expect(controller.transfers.busy).toBe(false);
  });

  it("keeps what was queued while an earlier batch was sending", async () => {
    const { app, controller, ports } = setupChat();
    const sending = deferred<SendOutcome>();
    ports.sendFiles.mockReturnValueOnce(sending.promise);
    app.drafts.addFile(app.activeDeviceId, REPORT, report);

    const done = controller.sendDraft();
    app.drafts.addFile(app.activeDeviceId, "C:\\docs\\next.txt", null);
    app.draft.text = "and this";
    sending.resolve({ status: "delivered" });
    await done;

    expect(app.draft.files.map((file) => file.path)).toEqual(["C:\\docs\\next.txt"]);
    expect(app.draft.text).toBe("and this");
  });

  it("refuses to send to an offline peer, and keeps the draft", async () => {
    const { app, controller, ports } = setupChat();
    app.devices.markOffline(laptop.id);
    app.draft.text = "are you there?";

    await controller.sendDraft();

    expect(app.messages.all).toEqual([]);
    expect(app.draft.text).toBe("are you there?");
    expect(ports.sendText).not.toHaveBeenCalled();
    expect(ports.notice).toHaveBeenCalledExactlyOnceWith("Laptop is offline");
  });

  it("waits for an app update to finish, and keeps the draft", async () => {
    const { app, controller, ports, world } = setupChat();
    world.updating = true;
    app.draft.text = "later";

    await controller.sendDraft();

    expect(app.messages.all).toEqual([]);
    expect(app.draft.text).toBe("later");
    expect(ports.notice).toHaveBeenCalledExactlyOnceWith(
      "Wait for the app update to finish before sending.",
    );
  });
});

describe("delivered or only sent", () => {
  it("marks a message sent when the peer cannot confirm it (LanDrop 1.8)", async () => {
    const { app, controller, ports } = setupChat();
    ports.sendText.mockResolvedValueOnce({ status: "sent" });
    app.draft.text = "old peer";
    await controller.sendDraft();
    expect(app.messages.all[0].status).toBe("sent");
  });

  it("is delivered only when every part of the message was confirmed", async () => {
    const { app, controller, ports } = setupChat();
    ports.sendText.mockResolvedValueOnce({ status: "delivered" });
    ports.sendFiles.mockResolvedValueOnce({ status: "sent" });
    app.draft.text = "caption";
    app.drafts.addFile(app.activeDeviceId, REPORT, report);
    await controller.sendDraft();
    expect(app.messages.all[0].status).toBe("sent");
  });
});

describe("failure and retry", () => {
  it("marks the message failed, says why, and logs it", async () => {
    const { app, controller, ports } = setupChat();
    ports.sendText.mockRejectedValueOnce(new BridgeError("connection", "connection refused"));
    app.draft.text = "hello";

    await controller.sendDraft();

    expect(app.messages.all[0]).toMatchObject({ status: "failed", error: "connection refused" });
    expect(ports.notice).toHaveBeenCalledExactlyOnceWith(
      "Not delivered to Laptop: connection refused",
    );
    expect(app.logs.entries.at(-1)).toMatchObject({
      level: "warn",
      text: "Send to Laptop failed: connection refused",
    });
    expect(controller.transfers.busy).toBe(false);
  });

  it("says an unconfirmed message may or may not have arrived, and retries it with its ID", async () => {
    const { app, controller, ports } = setupChat();
    ports.sendText.mockRejectedValueOnce(
      new BridgeError("delivery_unconfirmed", "Delivery was not confirmed"),
    );
    app.draft.text = "hello";

    await controller.sendDraft();

    const [message] = app.messages.all;
    expect(message).toMatchObject({ status: "failed", error: "Delivery was not confirmed" });
    expect(ports.notice).toHaveBeenCalledExactlyOnceWith(
      "Laptop didn't confirm your message. It may or may not have arrived.",
    );
    // The receiver merges a retry by message ID, so sending again is safe.
    await controller.retry(message.id);
    expect(ports.sendText).toHaveBeenLastCalledWith(
      laptop.id,
      "hello",
      expect.objectContaining({ messageId: message.id }),
    );
    expect(app.messages.all).toHaveLength(1);
    expect(app.messages.all[0].status).toBe("delivered");
  });

  it("does not send the files when their caption could not be sent", async () => {
    const { app, controller, ports } = setupChat();
    ports.sendText.mockRejectedValueOnce(new Error("peer went away"));
    app.draft.text = "caption";
    app.drafts.addFile(app.activeDeviceId, REPORT, report);
    await controller.sendDraft();
    expect(ports.sendFiles).not.toHaveBeenCalled();
    expect(app.messages.all[0]).toMatchObject({ status: "failed", error: "peer went away" });
  });

  it("retries with the same message ID, so the peer merges instead of duplicating", async () => {
    const { app, controller, ports } = setupChat();
    ports.sendFiles.mockRejectedValueOnce("timed out");
    app.draft.text = "caption";
    app.drafts.addFile(app.activeDeviceId, REPORT, report);
    await controller.sendDraft();
    const failed = app.messages.all[0];
    expect(failed.status).toBe("failed");

    await controller.retry(failed.id);

    expect(app.messages.all).toHaveLength(1);
    expect(app.messages.all[0]).toMatchObject({ id: failed.id, status: "delivered" });
    expect(app.messages.all[0].error).toBeUndefined();
    expect(ports.sendText).toHaveBeenCalledTimes(2);
    expect(ports.sendText.mock.calls[1][2].messageId).toBe(failed.id);
    expect(ports.sendFiles).toHaveBeenLastCalledWith(
      laptop.id,
      [REPORT],
      expect.objectContaining({ messageId: failed.id }),
      expect.any(Function),
    );
  });

  it("does not retry while the peer is offline", async () => {
    const { app, controller, ports } = setupChat();
    ports.sendText.mockRejectedValueOnce("timed out");
    app.draft.text = "hello";
    await controller.sendDraft();
    app.devices.markOffline(laptop.id);
    ports.notice.mockClear();

    await controller.retry(app.messages.all[0].id);

    expect(ports.sendText).toHaveBeenCalledOnce();
    expect(app.messages.all[0].status).toBe("failed");
    expect(ports.notice).toHaveBeenCalledExactlyOnceWith("Laptop is offline");
  });

  it("only retries messages that failed", async () => {
    const { app, controller, ports } = setupChat();
    app.draft.text = "fine";
    await controller.sendDraft();
    await controller.retry(app.messages.all[0].id);
    await controller.retry("no-such-message");
    expect(ports.sendText).toHaveBeenCalledOnce();
  });
});

describe("cancelling a transfer", () => {
  it("asks the backend to cancel that message's transfer", async () => {
    const { controller, ports } = setupChat();
    await controller.cancel("m1");
    expect(ports.cancelTransfer).toHaveBeenCalledExactlyOnceWith("m1");
    expect(ports.notice).not.toHaveBeenCalled();
  });

  it.each([
    ["the transfer already finished", async () => false],
    ["the backend cannot be reached", async () => Promise.reject(new Error("ipc"))],
  ])("says so when %s", async (_case, answer) => {
    const { controller, ports } = setupChat();
    ports.cancelTransfer.mockImplementationOnce(answer);
    await controller.cancel("m1");
    expect(ports.notice).toHaveBeenCalledExactlyOnceWith(
      "This transfer can no longer be cancelled",
    );
  });

  it("shows a cancelled send as cancelled, without an error message", async () => {
    const { app, controller, ports } = setupChat();
    ports.sendFiles.mockRejectedValueOnce(CANCELLED);
    app.drafts.addFile(app.activeDeviceId, REPORT, report);
    await controller.sendDraft();
    expect(app.messages.all[0]).toMatchObject({ status: "failed", error: "Cancelled" });
    expect(ports.notice).not.toHaveBeenCalled();
    expect(app.logs.entries).toEqual([]);
  });

  it("goes by the backend's code, not by what a message happens to say", async () => {
    const { app, controller, ports } = setupChat();
    // A peer's refusal whose text is "cancelled" is still a refusal.
    ports.sendFiles.mockRejectedValueOnce(new BridgeError("rejected", "cancelled"));
    app.drafts.addFile(app.activeDeviceId, REPORT, report);
    await controller.sendDraft();
    expect(app.messages.all[0]).toMatchObject({ status: "failed", error: "cancelled" });
    expect(ports.notice).toHaveBeenCalledExactlyOnceWith("Not delivered to Laptop: cancelled");
  });
});

describe("forwarding", () => {
  it("sends a copy with a new ID into the other conversation", async () => {
    const { app, controller, ports } = setupChat();
    app.draft.text = "see attached";
    app.drafts.addFile(app.activeDeviceId, REPORT, report);
    await controller.sendDraft();
    const original = app.messages.all[0];

    await controller.forward(original.id, phone.id);

    const copy = app.messages.all[1];
    expect(copy).toMatchObject({
      peerId: phone.id,
      direction: "sent",
      text: "see attached",
      status: "delivered",
      sendPaths: [REPORT],
    });
    expect(copy.id).not.toBe(original.id);
    expect(copy.attachments).toEqual(original.attachments);
    expect(ports.sendFiles).toHaveBeenLastCalledWith(
      phone.id,
      [REPORT],
      expect.objectContaining({ messageId: copy.id, peerIp: phone.ip }),
      expect.any(Function),
    );
    expect(ports.notice).toHaveBeenCalledExactlyOnceWith("Forwarding to Phone");
  });

  it("forwards a received message from where its files were saved", async () => {
    const { app, controller, ports } = setupChat();
    app.messages.receiveFiles({
      peerId: laptop.id,
      id: "in1",
      attachments: [{ name: "a.png", path: "D:\\dl\\a.png", type: "image" }],
    });

    await controller.forward("in1", phone.id);

    expect(ports.sendFiles.mock.calls[0][1]).toEqual(["D:\\dl\\a.png"]);
    expect(ports.sendText).not.toHaveBeenCalled();
  });

  it("does not forward to an offline device", async () => {
    const { app, controller, ports } = setupChat();
    app.messages.receiveText({ peerId: laptop.id, text: "pass it on", id: "in1" });
    app.devices.markOffline(phone.id);

    await controller.forward("in1", phone.id);

    expect(app.messages.all).toHaveLength(1);
    expect(ports.sendText).not.toHaveBeenCalled();
    expect(ports.notice).toHaveBeenCalledExactlyOnceWith("Phone is offline");
  });

  it("does not forward a deleted message or to an unknown device", async () => {
    const { app, controller, ports } = setupChat();
    const sent = app.messages.add({ peerId: laptop.id, direction: "sent", text: "oops" });
    app.messages.deleteOwnForEveryone(sent.id);
    await controller.forward(sent.id, phone.id);
    await controller.forward("no-such-message", phone.id);
    app.messages.receiveText({ peerId: laptop.id, text: "hi", id: "in1" });
    await controller.forward("in1", "no-such-device");
    expect(ports.sendText).not.toHaveBeenCalled();
    expect(ports.notice).not.toHaveBeenCalled();
  });
});

describe("editing", () => {
  function withSentMessage() {
    const context = setupChat();
    const sent = context.app.messages.add({ peerId: laptop.id, direction: "sent", text: "typo" });
    return { ...context, sent };
  }

  it("sends an edit to a peer that is online", async () => {
    const { app, controller, ports, sent } = withSentMessage();
    app.draft.startEditing(sent.id);
    app.draft.text = "fixed";

    await controller.sendDraft();

    expect(app.messages.get(sent.id)).toMatchObject({ text: "fixed" });
    expect(app.messages.get(sent.id)?.editedAt).toBeTruthy();
    expect(ports.sendChatEvent).toHaveBeenCalledExactlyOnceWith(
      laptop.id,
      { kind: "edit", id: sent.id, text: "fixed" },
      laptop.ip,
    );
    expect(ports.notice).not.toHaveBeenCalled();
    expect(ports.sendText).not.toHaveBeenCalled();
  });

  it("applies an edit while the peer is offline and says it stays on this device", async () => {
    const { app, controller, ports, sent } = withSentMessage();
    app.devices.markOffline(laptop.id);
    app.draft.startEditing(sent.id);
    app.draft.text = "fixed";

    await controller.sendDraft();

    expect(app.messages.get(sent.id)).toMatchObject({ text: "fixed" });
    expect(app.draft.editing).toBeNull();
    expect(ports.sendChatEvent).not.toHaveBeenCalled();
    expect(ports.notice).toHaveBeenCalledExactlyOnceWith(
      "Edited on this device only — Laptop is offline",
    );
  });

  it("says so when the peer runs a LanDrop that cannot take edits", async () => {
    const { app, controller, ports, sent } = withSentMessage();
    ports.sendChatEvent.mockResolvedValueOnce({ status: "unsupported" });
    app.draft.startEditing(sent.id);
    app.draft.text = "fixed";
    await controller.sendDraft();
    expect(app.messages.get(sent.id)?.text).toBe("fixed");
    expect(ports.notice).toHaveBeenCalledExactlyOnceWith(
      "Edited on this device only — Laptop runs an older LanDrop",
    );
  });

  it("says why when the edit could not be sent", async () => {
    const { app, controller, ports, sent } = withSentMessage();
    ports.sendChatEvent.mockRejectedValueOnce("timed out");
    app.draft.startEditing(sent.id);
    app.draft.text = "fixed";
    await controller.sendDraft();
    expect(ports.notice).toHaveBeenCalledExactlyOnceWith("Edited on this device only: timed out");
  });

  it("leaves the message alone when the edit is empty or changes nothing", async () => {
    const { app, controller, ports, sent } = withSentMessage();
    app.draft.text = "my draft";
    app.draft.startEditing(sent.id);
    app.draft.text = "   ";
    await controller.sendDraft();
    app.draft.startEditing(sent.id);
    await controller.sendDraft();

    expect(app.messages.get(sent.id)).toMatchObject({ text: "typo" });
    expect(app.messages.get(sent.id)?.editedAt).toBeUndefined();
    expect(ports.sendChatEvent).not.toHaveBeenCalled();
    // Leaving edit mode puts back what was being written before.
    expect(app.draft.text).toBe("my draft");
  });
});

describe("deleting", () => {
  it("deletes for everyone: a tombstone here, a delete event to the peer", async () => {
    const { app, controller, ports } = setupChat();
    const sent = app.messages.add({ peerId: laptop.id, direction: "sent", text: "oops" });

    await controller.deleteForEveryone(sent.id);

    expect(app.messages.get(sent.id)).toMatchObject({ deleted: true, text: "" });
    expect(ports.sendChatEvent).toHaveBeenCalledExactlyOnceWith(
      laptop.id,
      { kind: "delete", id: sent.id },
      laptop.ip,
    );
    expect(ports.notice).not.toHaveBeenCalled();
  });

  it("says when a deletion could not reach an offline or older peer", async () => {
    const { app, controller, ports } = setupChat();
    const first = app.messages.add({ peerId: laptop.id, direction: "sent", text: "one" });
    const second = app.messages.add({ peerId: laptop.id, direction: "sent", text: "two" });

    ports.sendChatEvent.mockResolvedValueOnce({ status: "unsupported" });
    await controller.deleteForEveryone(first.id);
    app.devices.markOffline(laptop.id);
    await controller.deleteForEveryone(second.id);

    expect(app.messages.all.every((message) => message.deleted)).toBe(true);
    expect(ports.notice.mock.calls).toEqual([
      ["Deleted on this device only — Laptop runs an older LanDrop"],
      ["Deleted on this device only — Laptop is offline"],
    ]);
  });

  it("cancels a send in flight before deleting it for everyone, leaving a plain tombstone", async () => {
    const { app, controller, ports } = setupChat();
    const sending = deferred<SendOutcome>();
    ports.sendFiles.mockReturnValueOnce(sending.promise);
    app.drafts.addFile(app.activeDeviceId, REPORT, report);
    const done = controller.sendDraft();
    const { id } = app.messages.all[0];

    await controller.deleteForEveryone(id);
    sending.reject(CANCELLED);
    await done;

    expect(ports.cancelTransfer).toHaveBeenCalledExactlyOnceWith(id);
    const tombstone = app.messages.get(id);
    expect(tombstone).toMatchObject({ deleted: true });
    expect(tombstone?.status).toBeUndefined();
    expect(tombstone?.error).toBeUndefined();
  });

  it("never deletes a received message for everyone", async () => {
    const { app, controller, ports } = setupChat();
    app.messages.receiveText({ peerId: laptop.id, text: "theirs", id: "in1" });
    await controller.deleteForEveryone("in1");
    expect(app.messages.get("in1")).toMatchObject({ text: "theirs" });
    expect(ports.sendChatEvent).not.toHaveBeenCalled();
  });

  it("deletes for me: gone from this device, nothing sent to the peer", () => {
    const { app, controller, ports } = setupChat();
    app.messages.receiveText({ peerId: laptop.id, text: "theirs", id: "in1" });
    controller.deleteForMe("in1");
    expect(app.messages.all).toEqual([]);
    expect(ports.sendChatEvent).not.toHaveBeenCalled();
    expect(ports.cancelTransfer).not.toHaveBeenCalled();
  });

  it("cancels the transfer of a message deleted for me while it is sending", async () => {
    const { app, controller, ports } = setupChat();
    const sending = deferred<SendOutcome>();
    ports.sendFiles.mockReturnValueOnce(sending.promise);
    app.drafts.addFile(app.activeDeviceId, REPORT, report);
    const done = controller.sendDraft();
    const { id } = app.messages.all[0];

    controller.deleteForMe(id);
    expect(ports.cancelTransfer).toHaveBeenCalledExactlyOnceWith(id);
    expect(app.messages.all).toEqual([]);

    sending.reject(CANCELLED);
    await done;
    // The failure of a message that no longer exists is not reported or revived.
    expect(app.messages.all).toEqual([]);
    expect(ports.notice).not.toHaveBeenCalled();
  });
});

describe("reacting", () => {
  it("sets my reaction and tells the peer", async () => {
    const { app, controller, ports } = setupChat();
    app.messages.receiveText({ peerId: laptop.id, text: "done!", id: "in1" });

    await controller.react("in1", "👍");

    expect(app.messages.get("in1")?.reactions).toEqual({ mine: "👍" });
    expect(ports.sendChatEvent).toHaveBeenCalledExactlyOnceWith(
      laptop.id,
      { kind: "react", id: "in1", emoji: "👍" },
      laptop.ip,
    );
  });

  it("removes the reaction when the same emoji is chosen again, and replaces a different one", async () => {
    const { app, controller, ports } = setupChat();
    app.messages.receiveText({ peerId: laptop.id, text: "done!", id: "in1" });
    await controller.react("in1", "👍");
    await controller.react("in1", "🔥");
    expect(app.messages.get("in1")?.reactions).toEqual({ mine: "🔥" });

    await controller.react("in1", "🔥");

    expect(app.messages.get("in1")?.reactions).toBeUndefined();
    expect(ports.sendChatEvent).toHaveBeenLastCalledWith(
      laptop.id,
      { kind: "react", id: "in1", emoji: null },
      laptop.ip,
    );
  });

  it("keeps the reaction on this device, quietly, when the peer cannot receive it", async () => {
    const { app, controller, ports } = setupChat();
    app.messages.receiveText({ peerId: laptop.id, text: "one", id: "in1" });
    app.messages.receiveText({ peerId: laptop.id, text: "two", id: "in2" });
    app.messages.receiveText({ peerId: laptop.id, text: "three", id: "in3" });

    ports.sendChatEvent.mockResolvedValueOnce({ status: "unsupported" });
    await controller.react("in1", "👍");
    ports.sendChatEvent.mockRejectedValueOnce("timed out");
    await controller.react("in2", "👍");
    app.devices.markOffline(laptop.id);
    await controller.react("in3", "👍");

    for (const id of ["in1", "in2", "in3"]) {
      expect(app.messages.get(id)?.reactions).toEqual({ mine: "👍" });
    }
    // Offline: nothing was even attempted.
    expect(ports.sendChatEvent).toHaveBeenCalledTimes(2);
    expect(ports.notice).not.toHaveBeenCalled();
  });

  it("ignores a reaction to a deleted message", async () => {
    const { app, controller, ports } = setupChat();
    const sent = app.messages.add({ peerId: laptop.id, direction: "sent", text: "oops" });
    app.messages.deleteOwnForEveryone(sent.id);
    await controller.react(sent.id, "👍");
    expect(app.messages.get(sent.id)?.reactions).toBeUndefined();
    expect(ports.sendChatEvent).not.toHaveBeenCalled();
  });
});

describe("durable copies of sent media (Android)", () => {
  const picked = "content://media/external/images/media/7";
  const durable = "/data/app/files/media_history/uuid_photo.jpg";

  /** sendFiles as it behaves on Android: it reports the copies it made, then sends. */
  function sendWithCopies(
    ports: ReturnType<typeof setupChat>["ports"],
    result: Promise<SendOutcome>,
  ) {
    ports.sendFiles.mockImplementation(async (_peer, paths, _options, onPrepared) => {
      onPrepared(
        paths.map((path): PreparedSendPath => ({
          originalPath: path,
          sendPath: "/cache/send/x",
          historyPath: durable,
        })),
      );
      return result;
    });
  }

  function setupWithSink() {
    const context = setupChat();
    const released: string[][] = [];
    context.app.messages.onFilesUnreferenced = (paths) => released.push(paths);
    context.app.drafts.addFile(context.app.activeDeviceId, picked, {
      name: "photo.jpg",
      size_bytes: 3,
      type: ".jpg",
    });
    return { ...context, released };
  }

  it("points the message at its durable copy once the send went through", async () => {
    const { app, controller, ports, released } = setupWithSink();
    sendWithCopies(ports, Promise.resolve({ status: "delivered" }));
    await controller.sendDraft();
    expect(app.messages.all[0].attachments?.[0].path).toBe(durable);
    expect(released.flat()).not.toContain(durable);
  });

  it("removes the copy when the send failed and no message shows it", async () => {
    const { app, controller, ports, released } = setupWithSink();
    sendWithCopies(ports, Promise.reject(new Error("peer went away")));
    await controller.sendDraft();
    expect(app.messages.all[0]).toMatchObject({ status: "failed" });
    expect(app.messages.all[0].attachments?.[0].path).toBe(picked);
    expect(released).toEqual([[durable]]);
  });

  it("removes the copy when the message was deleted while it was sending", async () => {
    const { app, controller, ports, released } = setupWithSink();
    const sending = deferred<SendOutcome>();
    sendWithCopies(ports, sending.promise);
    const done = controller.sendDraft();
    await vi.waitFor(() => expect(ports.sendFiles).toHaveBeenCalled());
    controller.deleteForMe(app.messages.all[0].id);
    sending.resolve({ status: "delivered" });
    await done;
    expect(released.flat()).toContain(durable);
  });
});
