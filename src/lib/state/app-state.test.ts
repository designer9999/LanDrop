import { afterEach, describe, expect, it, vi } from "vitest";
import { exportAppState, hydrateAppState } from "$lib/persistence/snapshot";
import type { DiscoveredPeer } from "$lib/platform/types";
import { AppState } from "./app-state.svelte";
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

/** Paths queued in the open conversation's draft. */
const queued = (app: AppState) => app.draft.files.map((file) => file.path);

afterEach(() => void vi.useRealTimers());

describe("session device discovery", () => {
  it("preserves files and text queued while an earlier file batch is sending", () => {
    const app = new AppState();
    app.drafts.addFile(app.activeDeviceId, "/outgoing/first.txt", null);
    app.drafts.addFile(app.activeDeviceId, "/outgoing/second.txt", null);
    const outgoingBatch = [...app.draft.files];
    app.drafts.addFile(app.activeDeviceId, "/outgoing/next.txt", null);
    app.draft.removeFile("/outgoing/first.txt");
    app.drafts.addFile(app.activeDeviceId, "/outgoing/first.txt", null);
    app.draft.text = "Send this next";
    app.drafts.removeSent(null, outgoingBatch);
    expect(queued(app)).toEqual(["/outgoing/next.txt", "/outgoing/first.txt"]);
    expect(app.draft.text).toBe("Send this next");
  });

  it("restores history and preferences without selecting or showing a stale device online", () => {
    const previous = new AppState();
    previous.upsertDevice(laptop);
    previous.devices.updateSettings(laptop.id, { color: 3, avatarIcon: "computer" });
    previous.messages.add({ peerId: laptop.id, direction: "sent", text: "Saved conversation" });
    const saved = { ...exportAppState(previous), activeDeviceId: laptop.id };
    const restored = new AppState();
    hydrateAppState(restored, saved, previous.messages.all);
    expect(restored.devices.online).toEqual([]);
    expect(restored.activeDevice).toBeNull();
    expect(restored.devices.all[0]).toMatchObject({ color: 3, avatarIcon: "computer", ip: "" });
    expect(restored.messages.forPeer(laptop.id)).toHaveLength(1);
    restored.upsertDevice(laptop);
    expect(restored.devices.online).toHaveLength(1);
    expect(restored.activeDevice?.color).toBe(3);
    expect(restored.messages.forPeer(laptop.id)[0].text).toBe("Saved conversation");
  });

  it("merges LAN and Tailscale updates into the same conversation", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.messages.add({ peerId: laptop.id, direction: "received", text: "hello" });
    app.upsertDevice({
      ...laptop,
      network: "tailscale",
      ip: "100.64.0.1",
      tailscale_ip: "100.64.0.1",
    });
    expect(app.devices.online).toHaveLength(1);
    expect(app.activeDevice).toMatchObject({
      network: "tailscale",
      lanIp: laptop.ip,
      tailscaleIp: "100.64.0.1",
    });
    expect(app.messages.forPeer(laptop.id)).toHaveLength(1);
  });

  it("keeps a departing peer's conversation open with its draft", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.upsertDevice({ ...laptop, id: "other" });
    app.draft.text = "Only for Laptop";
    app.devices.markOffline(laptop.id);
    app.upsertDevice({ ...laptop, id: "third" });
    expect(app.activeDevice?.id).toBe(laptop.id);
    expect(app.activeDeviceOnline).toBe(false);
    expect(app.draft.text).toBe("Only for Laptop");
    app.setActiveDevice("other");
    expect(app.draft.text).toBe("");
    expect(app.devices.online.map((device) => device.id)).toEqual(["other", "third"]);
    expect(app.devices.all).toHaveLength(3);
  });

  it("keeps the device list open on rediscovery and retains an offline draft without history", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.draft.text = "Unsaved";
    app.showDeviceList();
    app.upsertDevice(laptop);
    expect(app.activeDeviceId).toBeNull();
    app.devices.markOffline(laptop.id);
    expect(app.conversations.map(({ device }) => device.id)).toEqual([laptop.id]);
    app.drafts.forget(laptop.id);
    expect(app.conversations).toEqual([]);
  });

  it("merges queued files only on explicit choice without overwriting existing text or duplicating paths", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.draft.text = "Keep";
    app.drafts.addFile(laptop.id, "/a", null);
    app.setActiveDevice(null);
    app.drafts.addFile(null, "/a", null);
    app.drafts.addFile(null, "/b", null);
    app.openConversation(laptop.id, false);
    expect(queued(app)).toEqual(["/a"]);
    app.openConversation(laptop.id);
    expect(queued(app)).toEqual(["/a", "/b"]);
    expect(app.draft.text).toBe("Keep");
    expect(app.drafts.unassignedFileCount).toBe(0);
  });

  it("restores the draft if a batch operation removes its edit or reply target", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    const a = app.messages.add({ peerId: laptop.id, direction: "sent", text: "Old" });
    const b = app.messages.add({ peerId: laptop.id, direction: "received", text: "Hi" });
    app.draft.text = "Keep";
    app.draft.startEditing(a.id);
    app.messages.removeMany(new Set([a.id]));
    expect(app.draft.text).toBe("Keep");
    expect(app.draft.editing).toBeNull();
    app.draft.setReplyTo(b.id);
    app.messages.clear(laptop.id);
    expect(app.draft.text).toBe("Keep");
    expect(app.draft.value.replyTo).toBeUndefined();
  });

  it("undoes a log clear without losing events that arrived after it", () => {
    const { logs } = new AppState();
    logs.add("info", "before");
    const undo = logs.clear();
    logs.add("info", "after");
    undo();
    expect(logs.entries.map(({ text }) => text)).toEqual(["before", "after"]);
  });

  it("opens offline history and clears filters when switching conversations", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.upsertDevice({ ...laptop, id: "other" });
    app.devices.markOffline(laptop.id);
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
    app.drafts.addFile(app.activeDeviceId, "/hotkey/pick.png", null);
    app.upsertDevice(laptop);
    // Discovery alone neither opens a conversation nor retargets queued files.
    expect(app.activeDeviceId).toBeNull();
    expect(app.drafts.unassignedFileCount).toBe(1);
    app.setActiveDevice(laptop.id);
    expect(queued(app)).toEqual(["/hotkey/pick.png"]);
    expect(app.drafts.unassignedFileCount).toBe(0);
  });

  it("queues async attachments in the conversation they were started in", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.upsertDevice({ ...laptop, id: "other" });
    app.setActiveDevice(laptop.id);
    app.setActiveDevice("other");
    app.drafts.addFile(laptop.id, "/pasted.png", null);
    expect(queued(app)).toEqual([]);
    app.setActiveDevice(laptop.id);
    expect(queued(app)).toEqual(["/pasted.png"]);
  });

  it("keeps the unsent draft when switching from editing to replying", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    const old = app.messages.add({ peerId: laptop.id, direction: "sent", text: "old text" });
    app.draft.text = "hello";
    app.draft.startEditing(old.id);
    app.draft.setReplyTo(old.id);
    expect(app.draft.text).toBe("hello");
    expect(app.draft.editing).toBeNull();
    expect(app.draft.replyingTo?.id).toBe(old.id);
  });

  it("treats stored history as read when no read markers were saved", () => {
    // Two messages a moment apart: made within one millisecond, neither is the newer.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T10:00:00Z") });
    const previous = new AppState();
    previous.upsertDevice(laptop);
    previous.messages.receiveText({ peerId: laptop.id, text: "old news", id: "m1" });
    const { lastReadAt: _ignored, ...withoutMarkers } = exportAppState(previous);
    const restored = new AppState();
    hydrateAppState(restored, withoutMarkers, previous.messages.all);
    restored.upsertDevice({ ...laptop, id: "other" });
    expect(restored.totalUnread).toBe(0);
    vi.setSystemTime(new Date("2026-01-01T10:00:01Z"));
    restored.messages.receiveText({ peerId: laptop.id, text: "new", id: "m2" });
    expect(restored.conversations.find((c) => c.device.id === laptop.id)?.unread).toBe(1);
  });

  it("counts unread messages until the conversation is opened", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.upsertDevice({ ...laptop, id: "other" });
    app.messages.receiveText({ peerId: "other", text: "ping", id: "m1" });
    expect(app.conversations.find((c) => c.device.id === "other")?.unread).toBe(1);
    app.setActiveDevice("other");
    expect(app.conversations.find((c) => c.device.id === "other")?.unread).toBe(0);
  });

  it("restores the pre-edit draft when an edit is cancelled", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    const sent = app.messages.add({ peerId: laptop.id, direction: "sent", text: "typo" });
    app.draft.text = "half-written";
    app.draft.startEditing(sent.id);
    expect(app.draft.text).toBe("typo");
    app.draft.stopEditing();
    expect(app.draft.text).toBe("half-written");
    expect(app.messages.lastEditable(laptop.id)?.id).toBe(sent.id);
  });
});

describe("per-device receive folders", () => {
  it("shows the saved folder on listed devices and on ones discovered later", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.devices.setPeerFolders({ laptop: "D:\\Laptop", other: "D:\\Other" });
    expect(app.devices.all.find((d) => d.id === "laptop")?.outFolder).toBe("D:\\Laptop");
    app.upsertDevice({ ...laptop, id: "other" });
    expect(app.devices.all.find((d) => d.id === "other")?.outFolder).toBe("D:\\Other");
  });

  it("keeps a changed folder when the device is discovered again", () => {
    const app = new AppState();
    app.devices.setPeerFolders({ laptop: "D:\\Old" });
    app.upsertDevice(laptop);
    app.devices.updateSettings(laptop.id, { outFolder: "D:\\New" });
    app.upsertDevice({ ...laptop, ip: "192.168.1.11" });
    expect(app.activeDevice?.outFolder).toBe("D:\\New");
  });

  it("keeps a cleared folder cleared when the device is discovered again", () => {
    const app = new AppState();
    app.devices.setPeerFolders({ laptop: "D:\\Old" });
    app.upsertDevice(laptop);
    app.devices.updateSettings(laptop.id, { outFolder: undefined });
    app.upsertDevice(laptop);
    expect(app.activeDevice?.outFolder).toBeUndefined();
  });

  it("leaves the folder alone when only the avatar or colour changes", () => {
    const app = new AppState();
    app.devices.setPeerFolders({ laptop: "D:\\Old" });
    app.upsertDevice(laptop);
    app.devices.updateSettings(laptop.id, { color: 2 });
    app.upsertDevice(laptop);
    expect(app.activeDevice).toMatchObject({ color: 2, outFolder: "D:\\Old" });
  });
});

describe("forgetting a device", () => {
  it("removes the device with its messages, draft and read marker", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.upsertDevice({ ...laptop, id: "other" });
    app.messages.receiveText({ peerId: laptop.id, text: "hello", id: "m1" });
    app.messages.receiveText({ peerId: "other", text: "keep me", id: "m2" });
    app.draft.text = "unsent";
    app.markRead(laptop.id);

    app.forgetDevice(laptop.id);

    expect(app.devices.all.map((d) => d.id)).toEqual(["other"]);
    expect(app.messages.all.map((m) => m.id)).toEqual(["m2"]);
    expect(app.drafts.byPeer[laptop.id]).toBeUndefined();
    expect(app.readMarkers.lastReadAt[laptop.id]).toBeUndefined();
    expect(app.activeDeviceId).toBeNull();
  });

  it("does not come back as a placeholder after a restart", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.messages.receiveText({ peerId: laptop.id, text: "hello", id: "m1" });
    app.forgetDevice(laptop.id);

    const restored = new AppState();
    hydrateAppState(restored, exportAppState(app), app.messages.all);
    expect(restored.devices.all).toEqual([]);
    expect(restored.messages.all).toEqual([]);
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
    app.messages.onFilesUnreferenced = (paths) => released.push(paths);
    app.upsertDevice(laptop);
    return { app, released };
  }

  it("releases a message's files when it is deleted on this device", () => {
    const { app, released } = withSink();
    const sent = app.messages.add({
      peerId: laptop.id,
      direction: "sent",
      text: "",
      attachments: [copy("a.jpg"), copy("b.jpg")],
    });
    app.messages.remove(sent.id);
    expect(released).toEqual([["/data/media_history/a.jpg", "/data/media_history/b.jpg"]]);
  });

  it("releases them when the message becomes a tombstone, ours or the peer's", () => {
    const { app, released } = withSink();
    const sent = app.messages.add({
      peerId: laptop.id,
      direction: "sent",
      text: "",
      attachments: [copy("mine.jpg")],
    });
    app.messages.deleteOwnForEveryone(sent.id);
    app.messages.receiveFiles({
      peerId: laptop.id,
      id: "theirs",
      attachments: [copy("theirs.jpg")],
    });
    app.messages.receiveChatEvent(laptop.id, { kind: "delete", id: "theirs" });
    expect(released).toEqual([
      ["/data/media_history/mine.jpg"],
      ["/data/media_history/theirs.jpg"],
    ]);
  });

  it("keeps a file another message still shows", () => {
    const { app, released } = withSink();
    const original = app.messages.add({
      peerId: laptop.id,
      direction: "sent",
      text: "",
      attachments: [copy("shared.jpg")],
    });
    app.messages.add({
      peerId: laptop.id,
      direction: "sent",
      text: "forwarded",
      attachments: [copy("shared.jpg")],
    });
    app.messages.remove(original.id);
    expect(released).toEqual([]);
  });

  it("releases files when a chat is cleared, but not those of starred messages", () => {
    const { app, released } = withSink();
    const kept = app.messages.add({
      peerId: laptop.id,
      direction: "sent",
      text: "",
      attachments: [copy("starred.jpg")],
    });
    app.messages.toggleStar(kept.id);
    app.messages.add({
      peerId: laptop.id,
      direction: "sent",
      text: "",
      attachments: [copy("plain.jpg")],
    });
    app.messages.clear(laptop.id);
    expect(released).toEqual([["/data/media_history/plain.jpg"]]);
  });

  it("releases files when a conversation or a device is forgotten", () => {
    const { app, released } = withSink();
    app.upsertDevice({ ...laptop, id: "other" });
    app.messages.add({
      peerId: laptop.id,
      direction: "sent",
      text: "",
      attachments: [copy("one.jpg")],
    });
    app.messages.add({
      peerId: "other",
      direction: "sent",
      text: "",
      attachments: [copy("two.jpg")],
    });
    app.forgetConversation(laptop.id);
    app.forgetDevice("other");
    expect(released).toEqual([["/data/media_history/one.jpg"], ["/data/media_history/two.jpg"]]);
  });

  it("keeps every message and its files: the history has no cap", () => {
    const { app, released } = withSink();
    app.messages.add({
      peerId: laptop.id,
      direction: "sent",
      text: "",
      attachments: [copy("oldest.jpg")],
    });
    for (let index = 0; index < 2500; index += 1) {
      app.messages.add({ peerId: laptop.id, direction: "sent", text: `m${index}` });
    }
    expect(app.messages.all).toHaveLength(2501);
    expect(app.messages.all[0].attachments?.[0].name).toBe("oldest.jpg");
    expect(released).toEqual([]);
  });

  it("does not release anything for edits, reactions, stars or status changes", () => {
    const { app, released } = withSink();
    const sent = app.messages.add({
      peerId: laptop.id,
      direction: "sent",
      text: "caption",
      status: "sending",
      attachments: [copy("a.jpg")],
    });
    app.messages.setStatus(sent.id, "delivered");
    app.messages.editOwn(sent.id, "new caption");
    app.messages.react(sent.id, "👍");
    app.messages.toggleStar(sent.id);
    expect(released).toEqual([]);
  });
});

describe("opening a conversation from a notification or the list", () => {
  function setup() {
    const app = new AppState();
    for (const id of ["sender", "other"]) {
      app.upsertDevice({ id, alias: id, ip: "192.168.1.2", device_type: "desktop" });
    }
    app.setActiveDevice("other");
    return app;
  }

  it("opens the exact peer and clears history filters", () => {
    const app = setup();
    app.activeView = "settings";
    app.starredOnly = true;
    app.messageSearch = "old search";
    expect(app.openConversation("sender")).toBe(true);
    expect(app.activeDeviceId).toBe("sender");
    expect(app.activeView).toBe("transfer");
    expect(app.starredOnly).toBe(false);
    expect(app.messageSearch).toBe("");
  });

  it("opens an offline saved peer without making it discoverable or sendable", () => {
    const app = setup();
    app.devices.markOffline("sender");
    expect(app.openConversation("sender")).toBe(true);
    expect(app.activeDeviceOnline).toBe(false);
    expect(app.devices.online.map((device) => device.id)).toEqual(["other"]);
  });

  it("rejects unknown targets", () => {
    const app = setup();
    app.activeView = "settings";
    expect(app.openConversation("unknown")).toBe(false);
    expect(app.activeDeviceId).toBe("other");
    expect(app.activeView).toBe("settings");
  });

  it("keeps each conversation's draft with its own peer", () => {
    const app = setup();
    app.draft.text = "Private draft";
    app.drafts.addFile(app.activeDeviceId, "/draft.txt", null);
    expect(app.openConversation("sender")).toBe(true);
    expect(app.activeDeviceId).toBe("sender");
    expect(app.draft.text).toBe("");
    expect(queued(app)).toEqual([]);
    expect(app.openConversation("other")).toBe(true);
    expect(app.draft.text).toBe("Private draft");
    expect(queued(app)).toEqual(["/draft.txt"]);
  });
});

describe("message search", () => {
  it("finds text as it reads, across inline code, ignoring case", () => {
    const app = new AppState();
    app.upsertDevice(laptop);
    app.messages.add({ peerId: laptop.id, direction: "sent", text: "Run `pnpm test` first" });
    app.messages.add({ peerId: laptop.id, direction: "sent", text: "Nothing here" });
    expect(app.messages.search("RUN PNPM", laptop.id).map((m) => m.text)).toEqual([
      "Run `pnpm test` first",
    ]);
    expect(app.messages.search("`pnpm", laptop.id)).toHaveLength(1);
    expect(app.messages.search("walk", laptop.id)).toEqual([]);
  });
});

describe("changes to the history", () => {
  it("are reported with the list before and after, for the history database", () => {
    const app = new AppState();
    const changes: Array<[readonly unknown[], readonly unknown[]]> = [];
    app.messages.onChanged = (previous, next) => changes.push([previous, next]);
    app.messages.restore([]);
    expect(changes).toEqual([]);

    const sent = app.messages.add({ peerId: laptop.id, direction: "sent", text: "hi" });
    app.messages.toggleStar(sent.id);
    app.messages.react("unknown", "👍");
    app.messages.remove(sent.id);

    expect(changes.map(([previous, next]) => [previous.length, next.length])).toEqual([
      [0, 1],
      [1, 1],
      [1, 0],
    ]);
    // Each change starts from where the previous one ended.
    expect(changes[1][0]).toBe(changes[0][1]);
    expect(changes[2][0]).toBe(changes[1][1]);
  });
});

it("searches starred files by nested file name and limits bulk changes to the selection", () => {
  const app = new AppState();
  app.upsertDevice(laptop);
  const folder: MessageAttachment = {
    type: "folder",
    name: "Reports",
    path: "/Reports",
    children: [{ type: "file", name: "Budget.csv", path: "/Reports/Budget.csv" }],
  };
  const report = app.messages.add({
    peerId: laptop.id,
    direction: "received",
    text: "",
    attachments: [folder],
  });
  app.messages.add({ peerId: laptop.id, direction: "sent", text: "Budget" });
  const selection = new Set([report.id]);
  app.messages.setStarred(selection, true);
  expect(app.messages.search("budget", laptop.id, true).map((m) => m.id)).toEqual([report.id]);
  app.messages.removeMany(selection);
  expect(app.messages.search("budget", laptop.id)).toHaveLength(1);
});
