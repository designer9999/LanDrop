import { describe, expect, it } from "vitest";
import type { DiscoveredDevice, MessageEntry } from "$lib/state/model";
import { buildConversations } from "./conversations";

const device = (id: string, online = true): DiscoveredDevice => ({
  id,
  alias: id,
  deviceType: "desktop",
  ip: "",
  online,
  color: 0,
});

const at = (minute: number) => `2026-12-08T10:${String(minute).padStart(2, "0")}:00.000Z`;

const message = (
  id: string,
  peerId: string,
  minute: number,
  direction: MessageEntry["direction"] = "received",
): MessageEntry => ({ id, peerId, direction, text: id, timestamp: at(minute) });

describe("buildConversations", () => {
  it("lists devices that are online or have history, and no others", () => {
    const devices = [device("online"), device("history", false), device("gone", false)];
    const list = buildConversations(devices, [message("m1", "history", 1)], {});
    expect(list.map((c) => c.device.id)).toEqual(["history", "online"]);
  });

  it("puts the most recent activity first, then devices that are online", () => {
    const devices = [device("quiet", false), device("idle"), device("old"), device("new")];
    const messages = [message("m1", "old", 1), message("m2", "new", 5), message("m3", "quiet", 5)];
    const list = buildConversations(devices, messages, {});
    expect(list.map((c) => c.device.id)).toEqual(["new", "quiet", "old", "idle"]);
  });

  it("shows each conversation's newest message", () => {
    const messages = [message("m1", "a", 1), message("m2", "a", 2, "sent")];
    const [conversation] = buildConversations([device("a")], messages, {});
    expect(conversation.last?.id).toBe("m2");
  });

  it("counts unread received messages after the last read time", () => {
    const messages = [
      message("m1", "a", 1),
      message("m2", "a", 2),
      message("m3", "a", 3, "sent"),
      { ...message("m4", "a", 4), deleted: true },
    ];
    expect(buildConversations([device("a")], messages, {})[0].unread).toBe(2);
    expect(buildConversations([device("a")], messages, { a: at(1) })[0].unread).toBe(1);
    expect(buildConversations([device("a")], messages, { a: at(2) })[0].unread).toBe(0);
  });

  it("never shows the conversation on screen as unread", () => {
    const devices = [device("a"), device("b")];
    const messages = [message("m1", "a", 1), message("m2", "b", 2)];
    const list = buildConversations(devices, messages, {}, "a");
    expect(list.map((c) => [c.device.id, c.unread])).toEqual([
      ["b", 1],
      ["a", 0],
    ]);
  });
});
