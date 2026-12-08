import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deferred } from "$lib/chat/testing";
import type { MessageEntry } from "$lib/state/model";
import { HistoryWriter } from "./history-writer";

function message(id: string, extra: Partial<MessageEntry> = {}): MessageEntry {
  return {
    id,
    peerId: "laptop",
    direction: "sent",
    text: id,
    timestamp: `2026-12-08T10:00:0${id.length}.000Z`,
    ...extra,
  };
}

function setup() {
  const apply = vi.fn(async (_upserts: MessageEntry[], _deletes: string[]) => {});
  const onError = vi.fn<(error: unknown, attempt: number) => void>();
  const onRecovered = vi.fn();
  const onUnstorable = vi.fn<(message: MessageEntry) => void>();
  const writer = new HistoryWriter({ apply, onError, onRecovered, onUnstorable });
  let list: readonly MessageEntry[] = [];
  /** Change the message list the way MessagesState does, and tell the writer. */
  const change = (next: readonly MessageEntry[]) => {
    const previous = list;
    list = next;
    writer.record(previous, next);
  };
  return { writer, apply, onError, onRecovered, onUnstorable, change, current: () => list };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("HistoryWriter", () => {
  it("writes nothing before the stored history has been read", async () => {
    const { writer, apply, change } = setup();
    change([message("a")]);
    await vi.advanceTimersByTimeAsync(5000);
    await writer.flush();
    expect(apply).not.toHaveBeenCalled();
  });

  it("coalesces a burst of changes into one write, soon after the first", async () => {
    const { writer, apply, change, current } = setup();
    writer.begin();
    const a = message("a", { status: "sending" });
    change([a]);
    await vi.advanceTimersByTimeAsync(100);
    const delivered = { ...a, status: "delivered" as const };
    const b = message("b");
    change([delivered, b]);
    change([delivered, b, message("c")]);
    change(current().filter((entry) => entry.id !== "c"));
    expect(apply).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(150);
    // One write, with the latest version of each message; "c" came and went.
    expect(apply).toHaveBeenCalledOnce();
    const [upserts, deletes] = apply.mock.calls[0];
    expect(upserts).toEqual([delivered, b]);
    expect(deletes).toEqual(["c"]);
  });

  it("stores a send still in flight as failed, so a restart shows Retry", async () => {
    const { writer, apply, change } = setup();
    writer.begin();
    change([message("a", { status: "sending" })]);
    await writer.flush();
    expect(apply.mock.calls[0][0]).toEqual([
      message("a", { status: "failed", error: "Interrupted when LanDrop closed" }),
    ]);
  });

  it("flushes at once, ahead of the pending write, and writes nothing twice", async () => {
    const { writer, apply, change } = setup();
    writer.begin();
    change([message("a")]);
    await writer.flush();
    expect(apply).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1000);
    expect(apply).toHaveBeenCalledOnce();
    await writer.flush();
    expect(apply).toHaveBeenCalledOnce();
  });

  it("writes one change at a time: what arrives meanwhile waits for the write in flight", async () => {
    const { writer, apply, change, current } = setup();
    writer.begin();
    const first = deferred<void>();
    apply.mockReturnValueOnce(first.promise);
    change([message("a")]);
    const flushing = writer.flush();
    change([...current(), message("b")]);
    const second = writer.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(apply).toHaveBeenCalledOnce();
    first.resolve();
    await Promise.all([flushing, second]);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply.mock.calls[1][0].map((entry) => entry.id)).toEqual(["b"]);
  });

  it("keeps a failed write, says so, and retries it with what changed since", async () => {
    const { writer, apply, onError, onRecovered, change, current } = setup();
    writer.begin();
    apply.mockRejectedValueOnce(new Error("database is locked"));
    apply.mockRejectedValueOnce(new Error("database is locked"));
    change([message("a")]);
    await vi.advanceTimersByTimeAsync(250);
    expect(onError).toHaveBeenLastCalledWith(new Error("database is locked"), 1);

    // Changed while waiting to retry: the newer version is the one written.
    const starred = { ...current()[0], starred: true };
    change([starred]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(onError).toHaveBeenLastCalledWith(new Error("database is locked"), 2);
    await vi.advanceTimersByTimeAsync(2000);

    expect(apply).toHaveBeenCalledTimes(3);
    expect(apply.mock.calls[2]).toEqual([[starred], []]);
    expect(onRecovered).toHaveBeenCalledOnce();
    expect(writer.pending).toBe(0);
  });

  it("lets a flush fail loudly while the write stays queued", async () => {
    const { writer, apply, change } = setup();
    writer.begin();
    apply.mockRejectedValueOnce(new Error("disk full"));
    change([message("a")]);
    // The updater must know the history is not on disk before it closes the app.
    await expect(writer.flush()).rejects.toThrow("disk full");
    expect(writer.pending).toBe(1);
    await writer.flush();
    expect(apply).toHaveBeenLastCalledWith([message("a")], []);
    expect(writer.pending).toBe(0);
  });

  it("reports a message the database would refuse instead of failing every write", async () => {
    const { writer, apply, onUnstorable, change } = setup();
    writer.begin();
    const huge = message("huge", { text: "x".repeat(9 * 1024 * 1024) });
    change([message("a"), huge]);
    await writer.flush();
    expect(onUnstorable).toHaveBeenCalledExactlyOnceWith(huge);
    expect(apply).toHaveBeenCalledExactlyOnceWith([message("a")], []);
  });

  it("keeps what is pending when its timer is cancelled, for the next flush", async () => {
    const { writer, apply, change } = setup();
    writer.begin();
    change([message("a")]);
    writer.cancel();
    await vi.advanceTimersByTimeAsync(1000);
    expect(apply).not.toHaveBeenCalled();
    await writer.flush();
    expect(apply).toHaveBeenCalledOnce();
  });
});
