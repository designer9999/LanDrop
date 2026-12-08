import { describe, expect, it } from "vitest";
import { AppState } from "./app-state.svelte";
import type { DiscoveredPeer } from "$lib/api/bridge";
import type { MessageAttachment } from "./model";

const laptop: DiscoveredPeer = {
  id: "laptop",
  alias: "Laptop",
  device_type: "desktop",
  ip: "192.168.1.10",
  port: 53318,
  network: "lan",
  lan_ip: "192.168.1.10",
};

describe("session device discovery", () => {
  it("preserves files and text queued while an earlier file batch is sending", () => {
    const app = new AppState();
    app.addFile("/outgoing/first.txt", null);
    app.addFile("/outgoing/second.txt", null);
    const outgoingBatch = [...app.files];
    app.activeSends = 1;
    app.addFile("/outgoing/next.txt", null);
    app.removeFile("/outgoing/first.txt");
    app.addFile("/outgoing/first.txt", null);
    app.sendTextContent = "Send this next";
    app.removeSentFiles(outgoingBatch);
    expect(app.filePaths).toEqual(["/outgoing/next.txt", "/outgoing/first.txt"]);
    expect(app.sendTextContent).toBe("Send this next");
  });

  it("restores history and preferences without selecting or showing a stale device online", () => {
    const previous = new AppState();
    previous.upsertDevice(laptop);
    previous.updateDeviceSettings(laptop.id, { color: 3, avatarIcon: "computer" });
    previous.addMessage({ peerId: laptop.id, direction: "sent", text: "Saved conversation" });
    const saved = { ...previous.exportPersistedState(), activeDeviceId: laptop.id };
    const restored = new AppState();
    restored.hydratePersistedState(saved);
    expect(restored.onlineDevices).toEqual([]);
    expect(restored.activeDevice).toBeNull();
    expect(restored.devices[0]).toMatchObject({ color: 3, avatarIcon: "computer", ip: "" });
    expect(restored.getPeerMessages(laptop.id)).toHaveLength(1);
    restored.upsertDevice(laptop);
    expect(restored.onlineDevices).toHaveLength(1);
    expect(restored.activeDevice?.color).toBe(3);
    expect(restored.getPeerMessages(laptop.id)[0].text).toBe("Saved conversation");
  });

  it("merges LAN and Tailscale updates into the same conversation", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.addMessage({ peerId: laptop.id, direction: "received", text: "hello" });
    app.upsertDevice({
      ...laptop,
      network: "tailscale",
      ip: "100.64.0.1",
      tailscale_ip: "100.64.0.1",
    });
    expect(app.onlineDevices).toHaveLength(1);
    expect(app.activeDevice).toMatchObject({
      network: "tailscale",
      lanIp: laptop.ip,
      tailscaleIp: "100.64.0.1",
    });
    expect(app.getPeerMessages(laptop.id)).toHaveLength(1);
  });

  it("keeps a departing peer's conversation open, read-only, with its draft", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.upsertDevice({ ...laptop, id: "other" });
    app.sendTextContent = "Only for Laptop";
    app.markDeviceOffline(laptop.id);
    app.upsertDevice({ ...laptop, id: "third" });
    expect(app.activeDevice?.id).toBe(laptop.id);
    expect(app.activeDeviceOnline).toBe(false);
    expect(app.sendTextContent).toBe("Only for Laptop");
    app.setActiveDevice("other");
    expect(app.sendTextContent).toBe("");
    expect(app.onlineDevices.map((device) => device.id)).toEqual(["other", "third"]);
    expect(app.devices).toHaveLength(3);
  });

  it("opens offline history and clears filters when switching conversations", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.upsertDevice({ ...laptop, id: "other" });
    app.markDeviceOffline(laptop.id);
    app.setActiveDevice(laptop.id);
    expect(app.activeDevice?.id).toBe(laptop.id);
    expect(app.activeDeviceOnline).toBe(false);
    app.starredOnly = true;
    app.messageSearch = "old";
    app.setActiveDevice("other");
    expect(app.starredOnly).toBe(false);
    expect(app.messageSearch).toBe("");
  });

  it("waits for an explicit choice before attaching hotkey files to a conversation", () => {
    const app = new AppState();
    app.addFile("/hotkey/pick.png", null);
    app.upsertDevice(laptop);
    // Discovery alone neither opens a conversation nor retargets queued files.
    expect(app.activeDeviceId).toBeNull();
    expect(app.unassignedFileCount).toBe(1);
    app.setActiveDevice(laptop.id);
    expect(app.filePaths).toEqual(["/hotkey/pick.png"]);
    expect(app.unassignedFileCount).toBe(0);
  });

  it("queues async attachments in the conversation they were started in", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.upsertDevice({ ...laptop, id: "other" });
    app.setActiveDevice(laptop.id);
    app.setActiveDevice("other");
    app.addFileTo(laptop.id, "/pasted.png", null);
    expect(app.filePaths).toEqual([]);
    app.setActiveDevice(laptop.id);
    expect(app.filePaths).toEqual(["/pasted.png"]);
  });

  it("keeps the unsent draft when switching from editing to replying", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    const old = app.addMessage({ peerId: laptop.id, direction: "sent", text: "old text" });
    app.sendTextContent = "hello";
    app.startEditing(old.id);
    app.setReplyTo(old.id);
    expect(app.sendTextContent).toBe("hello");
    expect(app.editingMessage).toBeNull();
    expect(app.replyingTo?.id).toBe(old.id);
  });

  it("treats history from LanDrop 1.8 as already read", () => {
    const previous = new AppState();
    previous.upsertDevice(laptop);
    previous.receiveText({ peerId: laptop.id, text: "old news", id: "m1" });
    const { lastReadAt: _ignored, ...v1Snapshot } = previous.exportPersistedState();
    const restored = new AppState();
    restored.hydratePersistedState({ ...v1Snapshot, version: 1 });
    restored.upsertDevice({ ...laptop, id: "other" });
    expect(restored.totalUnread).toBe(0);
    restored.receiveText({ peerId: laptop.id, text: "new", id: "m2" });
    expect(restored.conversations.find((c) => c.device.id === laptop.id)?.unread).toBe(1);
  });

  it("counts unread messages until the conversation is opened", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.upsertDevice({ ...laptop, id: "other" });
    app.receiveText({ peerId: "other", text: "ping", id: "m1" });
    expect(app.conversations.find((c) => c.device.id === "other")?.unread).toBe(1);
    app.setActiveDevice("other");
    expect(app.conversations.find((c) => c.device.id === "other")?.unread).toBe(0);
  });

  it("restores the pre-edit draft when an edit is cancelled", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    const sent = app.addMessage({ peerId: laptop.id, direction: "sent", text: "typo" });
    app.sendTextContent = "half-written";
    app.startEditing(sent.id);
    expect(app.sendTextContent).toBe("typo");
    app.stopEditing();
    expect(app.sendTextContent).toBe("half-written");
    expect(app.lastEditableMessage(laptop.id)?.id).toBe(sent.id);
  });
});

describe("per-device receive folders", () => {
  it("shows the saved folder on listed devices and on ones discovered later", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.setPeerFolders({ laptop: "D:\\Laptop", other: "D:\\Other" });
    expect(app.devices.find((d) => d.id === "laptop")?.outFolder).toBe("D:\\Laptop");
    app.upsertDevice({ ...laptop, id: "other" });
    expect(app.devices.find((d) => d.id === "other")?.outFolder).toBe("D:\\Other");
  });

  it("keeps a changed folder when the device is discovered again", () => {
    const app = new AppState();
    app.setPeerFolders({ laptop: "D:\\Old" });
    app.upsertDevice(laptop);
    app.updateDeviceSettings(laptop.id, { outFolder: "D:\\New" });
    app.upsertDevice({ ...laptop, ip: "192.168.1.11" });
    expect(app.activeDevice?.outFolder).toBe("D:\\New");
  });

  it("keeps a cleared folder cleared when the device is discovered again", () => {
    const app = new AppState();
    app.setPeerFolders({ laptop: "D:\\Old" });
    app.upsertDevice(laptop);
    app.updateDeviceSettings(laptop.id, { outFolder: undefined });
    app.upsertDevice(laptop);
    expect(app.activeDevice?.outFolder).toBeUndefined();
  });

  it("leaves the folder alone when only the avatar or colour changes", () => {
    const app = new AppState();
    app.setPeerFolders({ laptop: "D:\\Old" });
    app.upsertDevice(laptop);
    app.updateDeviceSettings(laptop.id, { color: 2 });
    app.upsertDevice(laptop);
    expect(app.activeDevice).toMatchObject({ color: 2, outFolder: "D:\\Old" });
  });
});

describe("forgetting a device", () => {
  it("removes the device with its messages, draft and read marker", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.upsertDevice({ ...laptop, id: "other" });
    app.receiveText({ peerId: laptop.id, text: "hello", id: "m1" });
    app.receiveText({ peerId: "other", text: "keep me", id: "m2" });
    app.sendTextContent = "unsent";
    app.markRead(laptop.id);

    app.forgetDevice(laptop.id);

    expect(app.devices.map((d) => d.id)).toEqual(["other"]);
    expect(app.messages.map((m) => m.id)).toEqual(["m2"]);
    expect(app.drafts[laptop.id]).toBeUndefined();
    expect(app.lastReadAt[laptop.id]).toBeUndefined();
    expect(app.activeDeviceId).toBeNull();
  });

  it("does not come back as a placeholder after a restart", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.receiveText({ peerId: laptop.id, text: "hello", id: "m1" });
    app.forgetDevice(laptop.id);

    const restored = new AppState();
    restored.hydratePersistedState(app.exportPersistedState());
    expect(restored.devices).toEqual([]);
    expect(restored.messages).toEqual([]);
  });
});

describe("app-owned attachment copies", () => {
  const copy = (name: string): MessageAttachment => ({
    name,
    path: `/data/media_history/${name}`,
    type: "image",
  });

  function withSink() {
    const app = new AppState();
    const released: string[][] = [];
    app.onFilesUnreferenced = (paths) => released.push(paths);
    app.upsertDevice(laptop);
    return { app, released };
  }

  it("releases a message's files when it is deleted on this device", () => {
    const { app, released } = withSink();
    const sent = app.addMessage({
      peerId: laptop.id,
      direction: "sent",
      text: "",
      attachments: [copy("a.jpg"), copy("b.jpg")],
    });
    app.deleteForMe(sent.id);
    expect(released).toEqual([["/data/media_history/a.jpg", "/data/media_history/b.jpg"]]);
  });

  it("releases them when the message becomes a tombstone, ours or the peer's", () => {
    const { app, released } = withSink();
    const sent = app.addMessage({
      peerId: laptop.id,
      direction: "sent",
      text: "",
      attachments: [copy("mine.jpg")],
    });
    app.deleteOwnForEveryone(sent.id);
    app.receiveFiles({ peerId: laptop.id, id: "theirs", attachments: [copy("theirs.jpg")] });
    app.receiveChatEvent(laptop.id, { kind: "delete", id: "theirs" });
    expect(released).toEqual([
      ["/data/media_history/mine.jpg"],
      ["/data/media_history/theirs.jpg"],
    ]);
  });

  it("keeps a file another message still shows", () => {
    const { app, released } = withSink();
    const original = app.addMessage({
      peerId: laptop.id,
      direction: "sent",
      text: "",
      attachments: [copy("shared.jpg")],
    });
    app.addMessage({
      peerId: laptop.id,
      direction: "sent",
      text: "forwarded",
      attachments: [copy("shared.jpg")],
    });
    app.deleteForMe(original.id);
    expect(released).toEqual([]);
  });

  it("releases files when a chat is cleared, but not those of starred messages", () => {
    const { app, released } = withSink();
    const kept = app.addMessage({
      peerId: laptop.id,
      direction: "sent",
      text: "",
      attachments: [copy("starred.jpg")],
    });
    app.toggleStar(kept.id);
    app.addMessage({
      peerId: laptop.id,
      direction: "sent",
      text: "",
      attachments: [copy("plain.jpg")],
    });
    app.clearMessages(laptop.id);
    expect(released).toEqual([["/data/media_history/plain.jpg"]]);
  });

  it("releases files when a conversation or a device is forgotten", () => {
    const { app, released } = withSink();
    app.upsertDevice({ ...laptop, id: "other" });
    app.addMessage({
      peerId: laptop.id,
      direction: "sent",
      text: "",
      attachments: [copy("one.jpg")],
    });
    app.addMessage({
      peerId: "other",
      direction: "sent",
      text: "",
      attachments: [copy("two.jpg")],
    });
    app.forgetConversation(laptop.id);
    app.forgetDevice("other");
    expect(released).toEqual([["/data/media_history/one.jpg"], ["/data/media_history/two.jpg"]]);
  });

  it("releases the files of messages pruned from a full history", () => {
    const { app, released } = withSink();
    app.addMessage({
      peerId: laptop.id,
      direction: "sent",
      text: "",
      attachments: [copy("oldest.jpg")],
    });
    for (let index = 0; index < 2000; index += 1) {
      app.addMessage({ peerId: laptop.id, direction: "sent", text: `m${index}` });
    }
    expect(app.messages).toHaveLength(2000);
    expect(released).toEqual([["/data/media_history/oldest.jpg"]]);
  });

  it("does not release anything for edits, reactions, stars or status changes", () => {
    const { app, released } = withSink();
    const sent = app.addMessage({
      peerId: laptop.id,
      direction: "sent",
      text: "caption",
      status: "sending",
      attachments: [copy("a.jpg")],
    });
    app.setStatus(sent.id, "delivered");
    app.editOwn(sent.id, "new caption");
    app.react(sent.id, "👍");
    app.toggleStar(sent.id);
    expect(released).toEqual([]);
  });
});
