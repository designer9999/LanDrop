import { describe, expect, it } from "vitest";
import type { MessageEntry } from "$lib/state/model";
import { buildTimeline, dateLabel, trackArrivals } from "./timeline";

function msg(
  id: string,
  timestamp: string,
  direction: "sent" | "received" = "received",
): MessageEntry {
  return { id, peerId: "p", direction, text: id, timestamp };
}

const now = new Date(2026, 9, 24, 12, 0, 0);
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 9, day, hour, minute).toISOString();

describe("buildTimeline", () => {
  it("inserts a date separator per day and groups close messages", () => {
    const items = buildTimeline(
      [
        msg("a", at(23, 9)),
        msg("b", at(24, 9)),
        msg("c", at(24, 9, 2)),
        msg("d", at(24, 9, 3), "sent"),
      ],
      { now },
    );
    expect(
      items.map((item) =>
        item.kind === "message"
          ? `${item.message.id}:${item.position}`
          : item.kind === "date"
            ? item.label
            : item.kind,
      ),
    ).toEqual(["Yesterday", "a:solo", "Today", "b:first", "c:last", "d:solo"]);
  });

  it("splits groups separated by more than five minutes", () => {
    const items = buildTimeline([msg("a", at(24, 9)), msg("b", at(24, 9, 10))], { now });
    const positions = items.flatMap((item) => (item.kind === "message" ? [item.position] : []));
    expect(positions).toEqual(["solo", "solo"]);
  });

  it("places one unread divider before the first new received message", () => {
    const items = buildTimeline(
      [
        msg("a", at(24, 9)),
        msg("b", at(24, 10), "sent"),
        msg("c", at(24, 11)),
        msg("d", at(24, 11, 1)),
      ],
      { now, unreadAfter: at(24, 10) },
    );
    const kinds = items.map((item) => item.kind);
    expect(kinds.filter((kind) => kind === "unread")).toHaveLength(1);
    const unread = items.findIndex((item) => item.kind === "unread");
    expect(items[unread + 1]).toMatchObject({ message: { id: "c" } });
    expect(items[unread]).toMatchObject({ count: 2 });
  });
});

describe("buildTimeline keys", () => {
  it("keeps every key unique when the clock went backwards between messages", () => {
    const items = buildTimeline(
      [msg("a", at(24, 9)), msg("b", at(23, 9)), msg("c", at(24, 10)), msg("d", at(23, 10))],
      { now },
    );
    const keys = items.map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(items.filter((item) => item.kind === "date")).toHaveLength(4);
  });

  it("keeps the plain day key for the usual single separator per day", () => {
    const [first] = buildTimeline([msg("a", at(24, 9)), msg("b", at(24, 10))], { now });
    expect(first).toMatchObject({ kind: "date", key: "date-2026-9-24" });
  });
});

describe("trackArrivals", () => {
  const a = msg("a", at(24, 9));
  const b = msg("b", at(24, 10), "sent");
  const c = msg("c", at(24, 11));

  it("reports nothing on the first look", () => {
    expect(trackArrivals(null, [a, b], false).added).toEqual([]);
  });

  it("reports messages whose id was not there before", () => {
    const first = trackArrivals(null, [a], false);
    const second = trackArrivals(first.state, [a, b, c], false);
    expect(second.added.map((m) => m.id)).toEqual(["b", "c"]);
    expect(trackArrivals(second.state, [a, b, c], false).added).toEqual([]);
  });

  it("is not fooled by deletions or by a message replaced in place", () => {
    const first = trackArrivals(null, [a, b], false);
    expect(trackArrivals(first.state, [b], false).added).toEqual([]);
    expect(trackArrivals(first.state, [{ ...a, text: "edited" }, b], false).added).toEqual([]);
    // One removed and one arrived: the length is unchanged, the arrival still counts.
    expect(trackArrivals(first.state, [b, c], false).added.map((m) => m.id)).toEqual(["c"]);
  });

  it("reports nothing for a filtered list, nor when the filter is lifted", () => {
    const full = trackArrivals(null, [a, b, c], false);
    const filtered = trackArrivals(full.state, [b], true);
    expect(filtered.added).toEqual([]);
    // Back to the full list: it grew from one message to three, but nothing arrived.
    const cleared = trackArrivals(filtered.state, [a, b, c], false);
    expect(cleared.added).toEqual([]);
    const d = msg("d", at(24, 12));
    expect(trackArrivals(cleared.state, [a, b, c, d], false).added).toEqual([d]);
  });
});

describe("dateLabel", () => {
  it("names recent days and formats older ones", () => {
    expect(dateLabel(new Date(2026, 9, 24, 8), now)).toBe("Today");
    expect(dateLabel(new Date(2026, 9, 23, 8), now)).toBe("Yesterday");
    expect(dateLabel(new Date(2025, 0, 2), now)).toMatch(/2025/);
  });
});
