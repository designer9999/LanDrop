/** The parts working together: what one backend event or user action sets off across them. */
import { describe, expect, it } from "vitest";
import type { SendOutcome } from "$lib/platform/types";
import { deferred, laptop, phone, setupChat } from "./testing";

describe("transfer progress across a send", () => {
  it("shows progress while a send is in flight and drops what arrives after it finished", async () => {
    const { app, controller, ports } = setupChat();
    const sending = deferred<SendOutcome>();
    ports.sendFiles.mockReturnValueOnce(sending.promise);
    app.drafts.addFile(app.activeDeviceId, "C:\\docs\\big.zip", null);

    const done = controller.sendDraft();
    const [message] = app.messages.all;
    const progress = {
      direction: "send",
      phase: "transferring",
      message_id: message.id,
      total_bytes: 10,
    } as const;
    controller.handleProgress({ ...progress, sent_bytes: 5 });
    expect(controller.transfers.progress.get(message.id)).toMatchObject({ bytes: 5, total: 10 });

    sending.resolve({ status: "delivered" });
    await done;
    expect(controller.transfers.progress.has(message.id)).toBe(false);

    // The backend's last progress event can be delivered after the send has returned.
    controller.handleProgress({ ...progress, sent_bytes: 9 });
    expect(controller.transfers.progress.has(message.id)).toBe(false);
  });

  it("does not revive progress for a message deleted on this device", async () => {
    const { app, controller, ports } = setupChat();
    const sending = deferred<SendOutcome>();
    ports.sendFiles.mockReturnValueOnce(sending.promise);
    app.drafts.addFile(app.activeDeviceId, "C:\\docs\\big.zip", null);
    const done = controller.sendDraft();
    const [message] = app.messages.all;
    controller.handleProgress({
      direction: "send",
      phase: "transferring",
      message_id: message.id,
      sent_bytes: 2,
    });

    controller.deleteForMe(message.id);
    expect(controller.transfers.progress.has(message.id)).toBe(false);
    controller.handleProgress({
      direction: "send",
      phase: "transferring",
      message_id: message.id,
      sent_bytes: 5,
    });
    expect(controller.transfers.progress.has(message.id)).toBe(false);

    sending.resolve({ status: "delivered" });
    await done;
  });

  it("measures the rate with the injected clock", async () => {
    const { app, controller, ports, world } = setupChat();
    const sending = deferred<SendOutcome>();
    ports.sendFiles.mockReturnValueOnce(sending.promise);
    app.drafts.addFile(app.activeDeviceId, "C:\\docs\\big.zip", null);
    const done = controller.sendDraft();
    const [message] = app.messages.all;
    const progress = { direction: "send", phase: "transferring", message_id: message.id } as const;

    controller.handleProgress({ ...progress, sent_bytes: 0 });
    world.now = 1000;
    controller.handleProgress({ ...progress, sent_bytes: 4096 });
    expect(controller.transfers.progress.get(message.id)?.rateBps).toBe(4096);

    sending.resolve({ status: "delivered" });
    await done;
  });
});

describe("transfer progress across an incoming batch", () => {
  it("follows the batch until its files are in, then ignores late progress", () => {
    const { app, controller } = setupChat();
    const progress = { direction: "receive", message_id: "m1", peer_id: laptop.id } as const;

    controller.handleProgress({ ...progress, phase: "start", total_files: 2 });
    controller.handleProgress({ ...progress, phase: "transferring", received_bytes: 4 });
    expect(app.messages.get("m1")?.status).toBe("receiving");
    expect(controller.transfers.progress.get("m1")).toMatchObject({ bytes: 4 });
    expect(controller.transfers.receiving).toBe(true);

    controller.handleFiles({
      peer_id: laptop.id,
      id: "m1",
      files: ["a.txt"],
      file_details: [{ name: "a.txt", path: "C:\\dl\\a.txt", size: 4 }],
    });
    controller.handleProgress({ ...progress, phase: "transferring", received_bytes: 4 });
    expect(controller.transfers.progress.has("m1")).toBe(false);

    controller.handleProgress({ ...progress, phase: "done" });
    expect(controller.transfers.receiving).toBe(false);
  });

  it("removes the bar and the placeholder when the batch fails", () => {
    const { app, controller } = setupChat();
    const progress = { direction: "receive", message_id: "m1", peer_id: laptop.id } as const;
    controller.handleProgress({ ...progress, phase: "start" });
    controller.handleProgress({ ...progress, phase: "transferring", received_bytes: 4 });

    controller.handleProgress({ ...progress, phase: "error" });

    expect(controller.transfers.progress.has("m1")).toBe(false);
    expect(app.messages.all).toEqual([]);
    expect(controller.transfers.busy).toBe(false);
  });

  it("never draws one peer's transfer on a message from another conversation", () => {
    const { app, controller } = setupChat();
    const theirs = app.messages.add({ peerId: phone.id, direction: "sent", text: "to the phone" });
    const progress = { direction: "receive", message_id: theirs.id, peer_id: laptop.id } as const;

    controller.handleProgress({ ...progress, phase: "start", total_files: 1 });
    controller.handleProgress({ ...progress, phase: "transferring", received_bytes: 3 });

    expect(controller.transfers.progress.has(theirs.id)).toBe(false);
    expect(app.messages.get(theirs.id)?.status).toBeUndefined();
  });

  it("gives a 1.8 peer's transfer the shared indicator and no bubble", () => {
    const { app, controller } = setupChat();
    controller.handleProgress({ direction: "receive", phase: "start", total_bytes: 10 });
    controller.handleProgress({ direction: "receive", phase: "transferring", received_bytes: 5 });
    expect(controller.transfers.legacy).toMatchObject({ direction: "receive", bytes: 5 });
    expect(app.messages.all).toEqual([]);
    controller.handleProgress({ direction: "receive", phase: "done" });
    expect(controller.transfers.legacy).toBeNull();
  });
});

describe("what the user hears about incoming traffic", () => {
  it("chimes and notifies for a message that arrives in the background", () => {
    const { controller, ports } = setupChat();
    controller.handleText({ peer_id: laptop.id, text: "ping", id: "m1" });
    expect(ports.playSound).toHaveBeenCalledOnce();
    expect(ports.nativeNotification).toHaveBeenCalledExactlyOnceWith("Laptop", "ping", {
      kind: "peer",
      peerId: laptop.id,
    });
  });

  it("shows a message's plain text in the notification, without code fences", () => {
    const { controller, ports } = setupChat();
    controller.handleText({ peer_id: laptop.id, text: "Try:\n```sh\npnpm `test`\n```", id: "m1" });
    expect(ports.nativeNotification.mock.calls[0][1]).toBe("Try: pnpm `test`");
  });

  it("only chimes when the window has focus", () => {
    const { controller, ports, world } = setupChat();
    world.focused = true;
    controller.handleText({ peer_id: laptop.id, text: "ping", id: "m1" });
    expect(ports.playSound).toHaveBeenCalledOnce();
    expect(ports.nativeNotification).not.toHaveBeenCalled();
  });

  it("is silent with notifications off, and pops the window up only when that is on", () => {
    const { app, controller, ports } = setupChat();
    app.settings.setNotifications(false);
    controller.handleText({ peer_id: laptop.id, text: "ping", id: "m1" });
    expect(ports.playSound).not.toHaveBeenCalled();
    expect(ports.nativeNotification).not.toHaveBeenCalled();
    expect(ports.showWindow).not.toHaveBeenCalled();

    app.settings.setPopOnReceive(true);
    controller.handleFiles({
      peer_id: laptop.id,
      id: "m2",
      files: ["a.txt"],
      file_details: [{ name: "a.txt", path: "C:\\dl\\a.txt", size: 4 }],
    });
    expect(ports.showWindow).toHaveBeenCalledOnce();
  });
});
