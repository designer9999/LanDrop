import { describe, expect, it } from "vitest";
import type { MessageEntry } from "$lib/state/model";
import { diffMessages } from "./history-diff";

function message(id: string, text = id): MessageEntry {
  return {
    id,
    peerId: "laptop",
    direction: "received",
    text,
    timestamp: `2026-12-08T10:00:${id.padStart(2, "0")}.000Z`,
  };
}

const [a, b, c, d] = ["1", "2", "3", "4"].map((id) => message(id));

describe("diffMessages", () => {
  it("finds nothing when the list is the same list, or holds the same entries", () => {
    const list = [a, b, c];
    expect(diffMessages(list, list)).toEqual({ upserts: [], deletes: [] });
    expect(diffMessages(list, [a, b, c])).toEqual({ upserts: [], deletes: [] });
  });

  it("stores a message that was added, at the end or anywhere else", () => {
    expect(diffMessages([a, b], [a, b, c])).toEqual({ upserts: [c], deletes: [] });
    expect(diffMessages([a, c], [a, b, c])).toEqual({ upserts: [b], deletes: [] });
    expect(diffMessages([], [a])).toEqual({ upserts: [a], deletes: [] });
  });

  it("stores a message that was replaced by a changed copy, however small the change", () => {
    const starred = { ...b, starred: true };
    expect(diffMessages([a, b, c], [a, starred, c])).toEqual({ upserts: [starred], deletes: [] });
    // Equal content is not the same entry: the reducers replaced it, so it is written.
    const copy = { ...c };
    expect(diffMessages([a, b, c], [a, b, copy])).toEqual({ upserts: [copy], deletes: [] });
  });

  it("deletes a message that is gone", () => {
    expect(diffMessages([a, b, c], [a, c])).toEqual({ upserts: [], deletes: ["2"] });
    expect(diffMessages([a, b, c], [b, c])).toEqual({ upserts: [], deletes: ["1"] });
    expect(diffMessages([a], [])).toEqual({ upserts: [], deletes: ["1"] });
  });

  it("does not count a new order as a change: the database orders by time", () => {
    expect(diffMessages([a, b, c, d], [d, a, c, b])).toEqual({ upserts: [], deletes: [] });
  });

  it("handles a bulk change: a cleared conversation, a patch and an arrival at once", () => {
    const other = { ...message("9"), peerId: "phone" };
    const patched = { ...a, text: "edited" };
    const arrived = message("5");
    expect(diffMessages([a, b, other, c, d], [patched, other, arrived])).toEqual({
      upserts: [patched, arrived],
      deletes: ["2", "3", "4"],
    });
  });

  it("never deletes an id the next list still has", () => {
    // Ids are unique; a duplicate would be a bug elsewhere, but must not lose the message.
    expect(diffMessages([a, { ...a }, c], [a, c])).toEqual({ upserts: [], deletes: [] });
  });

  it("looks inside none of the messages of a long history around a change", () => {
    let reads = 0;
    const counted = (entry: MessageEntry) =>
      new Proxy(entry, {
        get(target, key, receiver) {
          reads += 1;
          return Reflect.get(target, key, receiver);
        },
      });
    const history = Array.from({ length: 50_000 }, (_, index) => counted(message(String(index))));
    const arrived = message("new");
    expect(diffMessages(history, [...history, arrived])).toEqual({
      upserts: [arrived],
      deletes: [],
    });
    const starred = { ...history[25_000], starred: true };
    const patched = history.with(25_000, starred);
    reads = 0;
    expect(diffMessages(history, patched)).toEqual({ upserts: [starred], deletes: [] });
    // The replaced message's id, and nothing else.
    expect(reads).toBe(1);
  });
});
