import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiscoveredPeer, SendOutcome } from "$lib/api/bridge";
import { AppState } from "$lib/state/app-state.svelte";
import { ChatController } from "./chat-controller.svelte";

const bridge = vi.hoisted(() => ({
  lanCancelTransfer: vi.fn(),
  lanSendChatEvent: vi.fn(),
  lanSendFiles: vi.fn(),
  lanSendText: vi.fn(),
  windowShow: vi.fn(),
}));
const native = vi.hoisted(() => ({ sendNativeNotification: vi.fn() }));
vi.mock("$lib/api/bridge", () => bridge);
vi.mock("$lib/utils/native-notifications", () => native);
vi.mock("$lib/utils/notification-sound", () => ({ playReceiveSound: vi.fn() }));

const laptop: DiscoveredPeer = {
  id: "laptop",
  alias: "Laptop",
  device_type: "desktop",
  ip: "192.168.1.10",
  port: 53318,
};
const phone: DiscoveredPeer = { ...laptop, id: "phone", alias: "Phone", ip: "192.168.1.11" };

function setup() {
  const app = new AppState();
  const notify = vi.fn<(message: string) => void>();
  const controller = new ChatController({ app, notify, updateInProgress: () => false });
  app.upsertDevice(laptop);
  app.upsertDevice(phone);
  app.setActiveDevice(laptop.id);
  return { app, controller, notify };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => (resolve = yes));
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  bridge.lanSendText.mockResolvedValue({ status: "delivered" });
  bridge.lanSendFiles.mockResolvedValue({ status: "delivered" });
  bridge.lanSendChatEvent.mockResolvedValue({ status: "delivered" });
  bridge.lanCancelTransfer.mockResolvedValue(true);
  native.sendNativeNotification.mockResolvedValue(undefined);
  vi.stubGlobal("document", { hasFocus: () => false });
});
afterEach(() => vi.unstubAllGlobals());

describe("editing", () => {
  it("applies an edit while the peer is offline and says it stays on this device", async () => {
    const { app, controller, notify } = setup();
    const sent = app.addMessage({ peerId: laptop.id, direction: "sent", text: "typo" });
    app.markDeviceOffline(laptop.id);
    app.startEditing(sent.id);
    app.sendTextContent = "fixed";

    await controller.sendDraft();

    expect(app.getMessage(sent.id)).toMatchObject({ text: "fixed" });
    expect(app.getMessage(sent.id)?.editedAt).toBeTruthy();
    expect(app.editingMessage).toBeNull();
    expect(bridge.lanSendChatEvent).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledExactlyOnceWith(
      "Edited on this device only — Laptop is offline",
    );
  });

  it("sends an edit to a peer that is online", async () => {
    const { app, controller, notify } = setup();
    const sent = app.addMessage({ peerId: laptop.id, direction: "sent", text: "typo" });
    app.startEditing(sent.id);
    app.sendTextContent = "fixed";

    await controller.sendDraft();

    expect(bridge.lanSendChatEvent).toHaveBeenCalledExactlyOnceWith(
      laptop.id,
      { kind: "edit", id: sent.id, text: "fixed" },
      laptop.ip,
    );
    expect(notify).not.toHaveBeenCalled();
  });

  it("still refuses to send a new message to an offline peer, and keeps the draft", async () => {
    const { app, controller, notify } = setup();
    app.markDeviceOffline(laptop.id);
    app.sendTextContent = "are you there?";

    await controller.sendDraft();

    expect(app.messages).toEqual([]);
    expect(app.sendTextContent).toBe("are you there?");
    expect(bridge.lanSendText).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledExactlyOnceWith("Laptop is offline");
  });
});

describe("reaction notifications", () => {
  it("announces a reaction from the peer the message was sent to", () => {
    const { app, controller } = setup();
    const sent = app.addMessage({ peerId: laptop.id, direction: "sent", text: "lunch?" });

    controller.handleChatEvent({ peer_id: laptop.id, kind: "react", id: sent.id, emoji: "👍" });

    expect(app.getMessage(sent.id)?.reactions).toEqual({ theirs: "👍" });
    expect(native.sendNativeNotification).toHaveBeenCalledExactlyOnceWith(
      "Laptop",
      "Reacted 👍 to “lunch?”",
      { kind: "peer", peerId: laptop.id },
    );
  });

  it("stays silent when another peer names a message outside its own conversation", () => {
    const { app, controller } = setup();
    const sent = app.addMessage({ peerId: laptop.id, direction: "sent", text: "private" });

    controller.handleChatEvent({ peer_id: phone.id, kind: "react", id: sent.id, emoji: "👀" });

    expect(app.getMessage(sent.id)?.reactions).toBeUndefined();
    expect(native.sendNativeNotification).not.toHaveBeenCalled();
  });

  it("stays silent for a reaction to a message that was deleted", () => {
    const { app, controller } = setup();
    const sent = app.addMessage({ peerId: laptop.id, direction: "sent", text: "oops" });
    app.deleteOwnForEveryone(sent.id);

    controller.handleChatEvent({ peer_id: laptop.id, kind: "react", id: sent.id, emoji: "👍" });

    expect(native.sendNativeNotification).not.toHaveBeenCalled();
  });
});

describe("durable copies of sent media (Android)", () => {
  const picked = "content://media/external/images/media/7";
  const durable = "/data/app/files/media_history/uuid_photo.jpg";

  /** lanSendFiles as it behaves on Android: it reports the copies it made, then sends. */
  function sendWithCopies(result: Promise<SendOutcome>) {
    bridge.lanSendFiles.mockImplementation(
      async (_peer: string, paths: string[], _options: unknown, onPrepared?: unknown) => {
        (onPrepared as (files: unknown[]) => void)(
          paths.map((path) => ({
            originalPath: path,
            sendPath: "/cache/send/x",
            historyPath: durable,
          })),
        );
        return result;
      },
    );
  }

  function setupWithSink() {
    const context = setup();
    const released: string[][] = [];
    context.app.onFilesUnreferenced = (paths) => released.push(paths);
    context.app.addFile(picked, { name: "photo.jpg", size_bytes: 3, type: ".jpg" });
    return { ...context, released };
  }

  it("points the message at its durable copy once the send went through", async () => {
    const { app, controller, released } = setupWithSink();
    sendWithCopies(Promise.resolve({ status: "delivered" }));
    await controller.sendDraft();
    expect(app.messages[0].attachments?.[0].path).toBe(durable);
    expect(released.flat()).not.toContain(durable);
  });

  it("removes the copy when the send failed and no message shows it", async () => {
    const { app, controller, released } = setupWithSink();
    sendWithCopies(Promise.reject(new Error("peer went away")));
    await controller.sendDraft();
    expect(app.messages[0]).toMatchObject({ status: "failed" });
    expect(app.messages[0].attachments?.[0].path).toBe(picked);
    expect(released).toEqual([[durable]]);
  });

  it("removes the copy when the message was deleted while it was sending", async () => {
    const { app, controller, released } = setupWithSink();
    const sending = deferred<SendOutcome>();
    sendWithCopies(sending.promise);
    const done = controller.sendDraft();
    await vi.waitFor(() => expect(bridge.lanSendFiles).toHaveBeenCalled());
    controller.deleteForMe(app.messages[0].id);
    sending.resolve({ status: "delivered" });
    await done;
    expect(released.flat()).toContain(durable);
  });
});

describe("transfer progress", () => {
  it("shows progress while a send is in flight and drops what arrives after it finished", async () => {
    const { app, controller } = setup();
    const sending = deferred<SendOutcome>();
    bridge.lanSendFiles.mockReturnValue(sending.promise);
    app.addFile("C:\\docs\\big.zip", null);

    const done = controller.sendDraft();
    const [message] = app.messages;
    controller.handleProgress({
      direction: "send",
      phase: "transferring",
      message_id: message.id,
      sent_bytes: 5,
      total_bytes: 10,
    });
    expect(app.progress.get(message.id)).toMatchObject({ bytes: 5, total: 10 });

    sending.resolve({ status: "delivered" });
    await done;
    expect(app.progress.has(message.id)).toBe(false);

    // The backend's last progress event can be delivered after the send has returned.
    controller.handleProgress({
      direction: "send",
      phase: "transferring",
      message_id: message.id,
      sent_bytes: 9,
      total_bytes: 10,
    });
    expect(app.progress.has(message.id)).toBe(false);
  });

  it("follows an incoming batch until its files are in, then ignores late progress", () => {
    const { app, controller } = setup();
    const progress = { direction: "receive", message_id: "m1", peer_id: laptop.id } as const;

    controller.handleProgress({ ...progress, phase: "start", total_files: 2 });
    controller.handleProgress({ ...progress, phase: "transferring", received_bytes: 4 });
    expect(app.getMessage("m1")?.status).toBe("receiving");
    expect(app.progress.get("m1")).toMatchObject({ bytes: 4 });

    controller.handleFiles({
      peer_id: laptop.id,
      id: "m1",
      files: ["a.txt"],
      file_details: [{ name: "a.txt", path: "C:\\dl\\a.txt", size: 4 }],
    });
    controller.handleProgress({ ...progress, phase: "transferring", received_bytes: 4 });
    expect(app.progress.has("m1")).toBe(false);
  });

  it("never draws one peer's transfer on a message from another conversation", () => {
    const { app, controller } = setup();
    const theirs = app.addMessage({ peerId: phone.id, direction: "sent", text: "to the phone" });

    controller.handleProgress({
      direction: "receive",
      phase: "start",
      message_id: theirs.id,
      peer_id: laptop.id,
      total_files: 1,
    });
    controller.handleProgress({
      direction: "receive",
      phase: "transferring",
      message_id: theirs.id,
      peer_id: laptop.id,
      received_bytes: 3,
    });

    expect(app.progress.has(theirs.id)).toBe(false);
    expect(app.getMessage(theirs.id)?.status).toBeUndefined();
  });

  it("does not revive progress for a message deleted on this device", async () => {
    const { app, controller } = setup();
    const sending = deferred<SendOutcome>();
    bridge.lanSendFiles.mockReturnValue(sending.promise);
    app.addFile("C:\\docs\\big.zip", null);
    const done = controller.sendDraft();
    const [message] = app.messages;

    controller.deleteForMe(message.id);
    controller.handleProgress({
      direction: "send",
      phase: "transferring",
      message_id: message.id,
      sent_bytes: 5,
      total_bytes: 10,
    });
    expect(app.progress.has(message.id)).toBe(false);

    sending.resolve({ status: "delivered" });
    await done;
  });
});
