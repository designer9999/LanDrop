import { describe, expect, it } from "vitest";
import { laptop, phone, setupChat } from "./testing";

const STRANGER = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("incoming text", () => {
  it("adds the message under the sender's ID, with the reply it answers", () => {
    const { app, controller } = setupChat();

    controller.handleText({
      peer_id: laptop.id,
      text: "sure",
      id: "m1",
      reply_to: "q1",
      reply_preview: "lunch?",
    });

    expect(app.messages.all).toHaveLength(1);
    expect(app.messages.get("m1")).toMatchObject({
      peerId: laptop.id,
      direction: "received",
      text: "sure",
      replyTo: "q1",
      replyPreview: "lunch?",
    });
    expect(app.logs.entries.at(-1)).toMatchObject({
      level: "info",
      text: "Received text from laptop (4 chars)",
    });
  });

  it("gives a message from a 1.8 peer, which sends no ID, a local one", () => {
    const { app, controller } = setupChat();
    controller.handleText({ peer_id: laptop.id, text: "old school" });
    expect(app.messages.all[0].id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("lists a sender that discovery has not announced, and says so in the log", () => {
    const { app, controller } = setupChat();

    controller.handleText({ peer_id: STRANGER, text: "hello?", id: "m1" });

    expect(app.devices.get(STRANGER)).toMatchObject({ alias: "Device-0f8fad5b", online: false });
    expect(app.messages.get("m1")?.peerId).toBe(STRANGER);
    expect(app.logs.entries.map((entry) => entry.text)).toContain(
      "Recovered hidden peer 0f8fad5b from inbound traffic",
    );
  });
});

describe("which conversation is open", () => {
  it("never retargets the open conversation or its draft", () => {
    const { app, controller } = setupChat();
    app.draft.text = "for the laptop";

    controller.handleText({ peer_id: phone.id, text: "ping", id: "m1" });

    expect(app.activeDeviceId).toBe(laptop.id);
    expect(app.draft.text).toBe("for the laptop");
    expect(app.conversations.find((c) => c.device.id === phone.id)?.unread).toBe(1);
  });

  it("opens the sender's conversation when none is open", () => {
    const { app, controller } = setupChat();
    app.setActiveDevice(null);
    controller.handleText({ peer_id: phone.id, text: "ping", id: "m1" });
    expect(app.activeDeviceId).toBe(phone.id);
  });

  it("keeps the list open when the user has deliberately gone back", () => {
    const { app, controller } = setupChat();
    app.showDeviceList();
    controller.handleText({ peer_id: phone.id, text: "ping", id: "m1" });
    expect(app.activeDeviceId).toBeNull();
    expect(app.totalUnread).toBe(1);
  });

  it("leaves Settings, and files waiting for a recipient, alone", () => {
    const { app, controller } = setupChat();
    app.setActiveDevice(null);
    app.activeView = "settings";
    controller.handleText({ peer_id: phone.id, text: "ping", id: "m1" });
    expect(app.activeDeviceId).toBeNull();

    app.activeView = "transfer";
    app.drafts.addFile(null, "C:\\picked.png", null);
    controller.handleText({ peer_id: phone.id, text: "ping again", id: "m2" });
    expect(app.activeDeviceId).toBeNull();
    expect(app.drafts.unassignedFileCount).toBe(1);
  });
});

describe("read state", () => {
  it("marks the message read when its conversation is on screen and the window has focus", () => {
    const { app, controller, world } = setupChat();
    world.focused = true;
    controller.handleText({ peer_id: laptop.id, text: "seen", id: "m1" });
    expect(app.readMarkers.lastReadAt[laptop.id]).toBe(app.messages.get("m1")?.timestamp);
  });

  it.each([
    ["the window is in the background", (c: ReturnType<typeof setupChat>) => void c],
    [
      "another conversation is open",
      (c: ReturnType<typeof setupChat>) => {
        c.world.focused = true;
        c.app.setActiveDevice(phone.id);
      },
    ],
    [
      "Settings is open",
      (c: ReturnType<typeof setupChat>) => {
        c.world.focused = true;
        c.app.activeView = "settings";
      },
    ],
  ])("leaves it unread when %s", (_case, arrange) => {
    const context = setupChat();
    arrange(context);
    context.controller.handleText({ peer_id: laptop.id, text: "unseen", id: "m1" });
    expect(context.app.readMarkers.lastReadAt[laptop.id]).toBeUndefined();
  });
});

describe("incoming files", () => {
  const photo = { name: "photo.jpg", path: "D:\\dl\\photo.jpg", size: 2048 };
  const notes = { name: "notes.txt", path: "D:\\dl\\notes.txt", size: 10 };

  it("adds the saved files as attachments and announces a single file by name", () => {
    const { app, controller, ports } = setupChat();

    controller.handleFiles({
      peer_id: laptop.id,
      id: "m1",
      files: ["photo.jpg"],
      file_details: [photo],
    });

    expect(app.messages.get("m1")?.attachments).toEqual([
      { name: "photo.jpg", path: "D:\\dl\\photo.jpg", size: "2.0 KB", type: "image" },
    ]);
    expect(ports.nativeNotification).toHaveBeenCalledExactlyOnceWith(
      "Laptop",
      "Received photo.jpg",
      { kind: "peer", peerId: laptop.id },
    );
  });

  it("shows a received voice note with its metadata and says so", () => {
    const { app, controller, ports } = setupChat();
    controller.handleFiles({
      peer_id: laptop.id,
      id: "m1",
      files: ["voice-note-1.m4a"],
      file_details: [{ name: "voice-note-1.m4a", path: "C:\\data\\voice\\v.m4a", size: 2048 }],
      voice: { duration_ms: 4200, waveform: "gIA=" },
    });
    expect(app.messages.get("m1")?.attachments).toEqual([
      {
        name: "voice-note-1.m4a",
        path: "C:\\data\\voice\\v.m4a",
        size: "2.0 KB",
        type: "audio",
        voice: { durationMs: 4200, waveform: "gIA=" },
      },
    ]);
    expect(ports.nativeNotification.mock.calls[0][1]).toBe("Voice message (0:04)");
  });

  it("plays an audio file without metadata as plain audio", () => {
    const { app, controller } = setupChat();
    controller.handleFiles({
      peer_id: laptop.id,
      id: "m1",
      files: ["song.mp3"],
      file_details: [{ name: "song.mp3", path: "D:\\dl\\song.mp3", size: 2048 }],
    });
    expect(app.messages.get("m1")?.attachments?.[0]).toEqual({
      name: "song.mp3",
      path: "D:\\dl\\song.mp3",
      size: "2.0 KB",
      type: "audio",
    });
  });

  it("counts a batch of several files", () => {
    const { controller, ports } = setupChat();
    controller.handleFiles({
      peer_id: laptop.id,
      id: "m1",
      files: ["photo.jpg", "notes.txt"],
      file_details: [photo, notes],
    });
    expect(ports.nativeNotification.mock.calls[0][1]).toBe("Received 2 items");
  });

  it("joins a caption and its files into one message, whichever arrives first", () => {
    const { app, controller } = setupChat();
    controller.handleText({ peer_id: laptop.id, text: "from the trip", id: "m1" });
    controller.handleFiles({
      peer_id: laptop.id,
      id: "m1",
      files: ["photo.jpg"],
      file_details: [photo],
    });
    expect(app.messages.all).toHaveLength(1);
    expect(app.messages.get("m1")).toMatchObject({ text: "from the trip" });
    expect(app.messages.get("m1")?.attachments).toHaveLength(1);
  });

  it("flags an interrupted batch and says how much of it arrived", () => {
    const { app, controller, ports } = setupChat();

    controller.handleFiles({
      peer_id: laptop.id,
      id: "m1",
      files: ["photo.jpg"],
      file_details: [photo],
      partial: true,
      expected_files: 3,
    });

    expect(app.messages.get("m1")).toMatchObject({
      status: "failed",
      error: "Some files did not arrive",
    });
    expect(ports.nativeNotification.mock.calls[0][1]).toBe("Received 1 of 3 items (interrupted)");
  });

  it("counts every file the batch wrote, not only the ones the event lists", () => {
    const { controller, ports } = setupChat();
    // The backend lists at most 200 files; file_count is how many were written.
    const listed = Array.from({ length: 200 }, (_, index) => ({
      name: `f${index}.txt`,
      path: `D:\\dl\\f${index}.txt`,
      size: 1,
    }));
    controller.handleFiles({
      peer_id: laptop.id,
      id: "m1",
      files: listed.map((file) => file.name),
      file_details: listed,
      file_count: 5000,
    });
    controller.handleFiles({
      peer_id: laptop.id,
      id: "m2",
      files: listed.map((file) => file.name),
      file_details: listed,
      file_count: 4000,
      partial: true,
      expected_files: 5000,
    });
    expect(ports.nativeNotification.mock.calls.map((call) => call[1])).toEqual([
      "Received 5000 items",
      "Received 4000 of 5000 items (interrupted)",
    ]);
  });

  it("gives a received folder the count of every file in it, though only some are listed", () => {
    const { app, controller } = setupChat();
    const listed = Array.from({ length: 200 }, (_, index) => ({
      name: `trip/${index}.jpg`,
      path: `D:\\dl\\trip\\${index}.jpg`,
      size: 1,
    }));
    controller.handleFiles({
      peer_id: laptop.id,
      id: "m1",
      files: listed.map((file) => file.name),
      file_details: listed,
      file_count: 5000,
    });
    expect(app.messages.get("m1")?.attachments).toMatchObject([
      { name: "trip", type: "folder", fileCount: 5000 },
    ]);
  });

  it("groups the files of a received folder into one attachment", () => {
    const { app, controller } = setupChat();
    controller.handleFiles({
      peer_id: laptop.id,
      id: "m1",
      files: ["trip/a.jpg", "trip/b.jpg"],
      file_details: [
        { name: "trip/a.jpg", path: "D:\\dl\\trip\\a.jpg", size: 1024 },
        { name: "trip/b.jpg", path: "D:\\dl\\trip\\b.jpg", size: 1024 },
      ],
    });
    expect(app.messages.get("m1")?.attachments).toMatchObject([
      { name: "trip", path: "D:\\dl\\trip", type: "folder", fileCount: 2 },
    ]);
  });
});

describe("an incoming batch from its first byte", () => {
  const batch = { direction: "receive", message_id: "m1", peer_id: laptop.id } as const;

  it("shows a placeholder while the files arrive and fills it when they are saved", () => {
    const { app, controller } = setupChat();

    controller.handleProgress({ ...batch, phase: "start", total_files: 1 });
    expect(app.messages.get("m1")).toMatchObject({ direction: "received", status: "receiving" });
    expect(app.messages.get("m1")?.attachments).toBeUndefined();

    controller.handleFiles({
      peer_id: laptop.id,
      id: "m1",
      files: ["a.txt"],
      file_details: [{ name: "a.txt", path: "D:\\dl\\a.txt", size: 4 }],
    });
    expect(app.messages.get("m1")?.status).toBeUndefined();
    expect(app.messages.get("m1")?.attachments).toHaveLength(1);
  });

  it("drops an empty placeholder when the transfer fails", () => {
    const { app, controller } = setupChat();
    controller.handleProgress({ ...batch, phase: "start" });
    controller.handleProgress({ ...batch, phase: "error" });
    expect(app.messages.all).toEqual([]);
  });

  it("keeps a caption that already arrived and flags the batch as interrupted", () => {
    const { app, controller } = setupChat();
    controller.handleText({ peer_id: laptop.id, text: "the files", id: "m1" });
    controller.handleProgress({ ...batch, phase: "start" });
    controller.handleProgress({ ...batch, phase: "error" });
    expect(app.messages.get("m1")).toMatchObject({
      text: "the files",
      status: "failed",
      error: "The transfer was interrupted",
    });
  });

  it("lists a sender that discovery has not announced", () => {
    const { app, controller } = setupChat();
    controller.handleProgress({ ...batch, peer_id: STRANGER, phase: "start" });
    expect(app.devices.get(STRANGER)).toBeDefined();
    expect(app.messages.get("m1")?.peerId).toBe(STRANGER);
  });
});

describe("edits, deletions and reactions from the peer", () => {
  it("applies an edit to a message that peer sent", () => {
    const { app, controller } = setupChat();
    controller.handleText({ peer_id: laptop.id, text: "typo", id: "m1" });
    controller.handleChatEvent({ peer_id: laptop.id, kind: "edit", id: "m1", text: "fixed" });
    expect(app.messages.get("m1")).toMatchObject({ text: "fixed" });
    expect(app.messages.get("m1")?.editedAt).toBeTruthy();
  });

  it("turns a message the peer deleted into a tombstone", () => {
    const { app, controller } = setupChat();
    controller.handleText({ peer_id: laptop.id, text: "oops", id: "m1" });
    controller.handleChatEvent({ peer_id: laptop.id, kind: "delete", id: "m1" });
    expect(app.messages.get("m1")).toMatchObject({ deleted: true, text: "" });
  });

  it("lets a peer edit or delete only what it sent itself", () => {
    const { app, controller } = setupChat();
    const mine = app.messages.add({ peerId: laptop.id, direction: "sent", text: "mine" });
    controller.handleText({ peer_id: phone.id, text: "the phone's", id: "p1" });

    controller.handleChatEvent({ peer_id: laptop.id, kind: "edit", id: mine.id, text: "hacked" });
    controller.handleChatEvent({ peer_id: laptop.id, kind: "delete", id: "p1" });

    expect(app.messages.get(mine.id)?.text).toBe("mine");
    expect(app.messages.get("p1")).toMatchObject({ text: "the phone's" });
  });

  it("announces a reaction from the peer the message was sent to", () => {
    const { app, controller, ports } = setupChat();
    const sent = app.messages.add({ peerId: laptop.id, direction: "sent", text: "lunch?" });

    controller.handleChatEvent({ peer_id: laptop.id, kind: "react", id: sent.id, emoji: "👍" });

    expect(app.messages.get(sent.id)?.reactions).toEqual({ theirs: "👍" });
    expect(ports.nativeNotification).toHaveBeenCalledExactlyOnceWith(
      "Laptop",
      "Reacted 👍 to “lunch?”",
      { kind: "peer", peerId: laptop.id },
    );
  });

  it("records a reaction to its own message without announcing it", () => {
    const { app, controller, ports } = setupChat();
    controller.handleText({ peer_id: laptop.id, text: "great news", id: "m1" });
    ports.nativeNotification.mockClear();

    controller.handleChatEvent({ peer_id: laptop.id, kind: "react", id: "m1", emoji: "🎉" });

    expect(app.messages.get("m1")?.reactions).toEqual({ theirs: "🎉" });
    expect(ports.nativeNotification).not.toHaveBeenCalled();
  });

  it("clears the peer's reaction without announcing it", () => {
    const { app, controller, ports } = setupChat();
    const sent = app.messages.add({ peerId: laptop.id, direction: "sent", text: "lunch?" });
    controller.handleChatEvent({ peer_id: laptop.id, kind: "react", id: sent.id, emoji: "👍" });
    ports.nativeNotification.mockClear();

    controller.handleChatEvent({ peer_id: laptop.id, kind: "react", id: sent.id, emoji: null });

    expect(app.messages.get(sent.id)?.reactions).toBeUndefined();
    expect(ports.nativeNotification).not.toHaveBeenCalled();
  });

  it("stays silent when another peer names a message outside its own conversation", () => {
    const { app, controller, ports } = setupChat();
    const sent = app.messages.add({ peerId: laptop.id, direction: "sent", text: "private" });

    controller.handleChatEvent({ peer_id: phone.id, kind: "react", id: sent.id, emoji: "👀" });

    expect(app.messages.get(sent.id)?.reactions).toBeUndefined();
    expect(ports.nativeNotification).not.toHaveBeenCalled();
  });

  it("stays silent for a reaction to a message that was deleted", () => {
    const { app, controller, ports } = setupChat();
    const sent = app.messages.add({ peerId: laptop.id, direction: "sent", text: "oops" });
    app.messages.deleteOwnForEveryone(sent.id);

    controller.handleChatEvent({ peer_id: laptop.id, kind: "react", id: sent.id, emoji: "👍" });

    expect(ports.nativeNotification).not.toHaveBeenCalled();
  });
});
