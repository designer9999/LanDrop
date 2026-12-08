import { describe, expect, it } from "vitest";
import type { MessageEntry } from "$lib/state/model";
import {
  buildTimeline,
  dateLabel,
  firstUnreadIndex,
  formatListTime,
  formatTime,
  keepUnchanged,
  trackArrivals,
} from "./timeline";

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

describe("buildTimeline over a window of the list", () => {
  const list = [
    msg("a", at(23, 9)),
    msg("b", at(24, 9)),
    msg("c", at(24, 9, 2)),
    msg("d", at(24, 9, 3)),
    msg("e", at(24, 9, 4)),
  ];
  const describeItems = (items: ReturnType<typeof buildTimeline>) =>
    items.map((item) =>
      item.kind === "message"
        ? `${item.message.id}:${item.position}`
        : item.kind === "date"
          ? item.label
          : `unread:${item.count}`,
    );

  it("lays out only the window, grouping its edges with the messages around it", () => {
    expect(describeItems(buildTimeline(list, { now, start: 2, end: 4 }))).toEqual([
      "Today",
      "c:middle",
      "d:middle",
    ]);
  });

  it("counts the unread across the whole list, and marks the first only where it is shown", () => {
    const unreadAfter = at(24, 9, 1);
    expect(describeItems(buildTimeline(list, { now, unreadAfter, start: 2 }))).toEqual([
      "Today",
      "unread:3",
      "c:middle",
      "d:middle",
      "e:last",
    ]);
    expect(describeItems(buildTimeline(list, { now, unreadAfter, start: 3 }))).toEqual([
      "Today",
      "d:middle",
      "e:last",
    ]);
  });

  it("finds the first unread message", () => {
    expect(firstUnreadIndex(list, at(24, 9, 1))).toBe(2);
    expect(firstUnreadIndex(list, at(24, 12))).toBe(-1);
    expect(firstUnreadIndex(list, undefined)).toBe(-1);
    expect(firstUnreadIndex([msg("s", at(24, 10), "sent")], at(24, 9))).toBe(-1);
  });
});

describe("keepUnchanged", () => {
  const list = [msg("a", at(24, 9)), msg("b", at(24, 9, 1)), msg("c", at(24, 11))];

  it("hands back the earlier item for every row that did not change", () => {
    const before = buildTimeline(list, { now, start: 1 });
    const after = keepUnchanged(before, buildTimeline(list, { now }));
    expect(after).toHaveLength(4);
    expect(after[2]).toBe(before[1]);
    expect(after[3]).toBe(before[2]);
    expect(after[0]).toBe(before[0]);
  });

  it("takes the new item for a row whose message, grouping or count changed", () => {
    const before = buildTimeline(list, { now, unreadAfter: at(24, 10) });
    const edited = { ...list[2], text: "edited" };
    const grown = [list[0], list[1], edited, msg("d", at(24, 11, 1))];
    const after = keepUnchanged(before, buildTimeline(grown, { now, unreadAfter: at(24, 10) }));
    const byKey = new Map(before.map((item) => [item.key, item]));
    expect(after.find((item) => item.key === "a")).toBe(byKey.get("a"));
    expect(after.find((item) => item.key === "c")).not.toBe(byKey.get("c"));
    expect(after.find((item) => item.key === "unread")).toMatchObject({ count: 2 });
    expect(after.find((item) => item.key === "unread")).not.toBe(byKey.get("unread"));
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

describe("formatTime and formatListTime", () => {
  it("read as the locale's own date and time strings", () => {
    const time = new Date(2026, 9, 24, 14, 5).toISOString();
    expect(formatTime(time)).toBe(
      new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    );
    expect(formatTime("not a time")).toBe("");
    const older = new Date(2026, 8, 3, 9);
    expect(formatListTime(older.toISOString(), now)).toBe(
      older.toLocaleDateString(undefined, { day: "numeric", month: "short" }),
    );
    const lastYear = new Date(2025, 0, 2);
    expect(dateLabel(lastYear, now)).toBe(
      lastYear.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }),
    );
  });
});

describe("dateLabel", () => {
  it("names recent days and formats older ones", () => {
    expect(dateLabel(new Date(2026, 9, 24, 8), now)).toBe("Today");
    expect(dateLabel(new Date(2026, 9, 23, 8), now)).toBe("Yesterday");
    expect(dateLabel(new Date(2025, 0, 2), now)).toMatch(/2025/);
  });
});
