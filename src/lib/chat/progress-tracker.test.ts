import { describe, expect, it } from "vitest";
import type { TransferProgress } from "$lib/platform/types";
import type { MessageEntry } from "$lib/state/model";
import { ProgressTracker } from "./progress-tracker.svelte";

/** A tracker over a hand-made history and a clock the test moves. */
function setup(...messages: MessageEntry[]) {
  const history = new Map(messages.map((message) => [message.id, message]));
  const clock = { now: 0 };
  const tracker = new ProgressTracker({
    message: (id) => history.get(id),
    now: () => clock.now,
  });
  return { tracker, history, clock };
}

const sending: MessageEntry = {
  id: "out",
  peerId: "laptop",
  direction: "sent",
  text: "",
  timestamp: "2026-12-08T10:00:00.000Z",
  status: "sending",
};
const receiving: MessageEntry = {
  id: "in",
  peerId: "laptop",
  direction: "received",
  text: "",
  timestamp: "2026-12-08T10:00:00.000Z",
  status: "receiving",
};

const sendOf = (bytes: number, extra: Partial<TransferProgress> = {}): TransferProgress => ({
  direction: "send",
  phase: "transferring",
  message_id: "out",
  sent_bytes: bytes,
  total_bytes: 1000,
  ...extra,
});

describe("per-message progress", () => {
  it("follows a send while its message is sending", () => {
    const { tracker } = setup(sending);
    tracker.handle(sendOf(250, { sent_files: 1, total_files: 4 }));
    expect(tracker.progress.get("out")).toEqual({
      bytes: 250,
      total: 1000,
      files: 1,
      totalFiles: 4,
      rateBps: undefined,
    });
  });

  it("follows an incoming batch by its received bytes", () => {
    const { tracker } = setup(receiving);
    tracker.handle({
      direction: "receive",
      phase: "transferring",
      message_id: "in",
      peer_id: "laptop",
      received_bytes: 40,
      received_files: 2,
      total_bytes: 100,
      total_files: 3,
    });
    expect(tracker.progress.get("in")).toMatchObject({ bytes: 40, total: 100, files: 2 });
  });

  it("drops the bar when the transfer is done or failed", () => {
    for (const phase of ["done", "error"] as const) {
      const { tracker } = setup(sending);
      tracker.handle(sendOf(250));
      tracker.handle(sendOf(1000, { phase }));
      expect(tracker.progress.has("out")).toBe(false);
    }
  });

  it("ignores progress that arrives after the message stopped sending", () => {
    const { tracker, history } = setup(sending);
    tracker.handle(sendOf(250));
    history.set("out", { ...sending, status: "delivered" });
    tracker.handle(sendOf(900));
    expect(tracker.progress.has("out")).toBe(false);
  });

  it("ignores progress for a message that is gone, or was never ours to send", () => {
    const { tracker } = setup(receiving);
    tracker.handle(sendOf(250, { message_id: "deleted" }));
    tracker.handle(sendOf(250, { message_id: "in" }));
    expect(tracker.progress.size).toBe(0);
  });

  it("never draws one peer's transfer on a message from another conversation", () => {
    const { tracker } = setup(receiving);
    tracker.handle({
      direction: "receive",
      phase: "transferring",
      message_id: "in",
      peer_id: "phone",
      received_bytes: 3,
    });
    expect(tracker.progress.has("in")).toBe(false);
  });

  it("forgets a message on request", () => {
    const { tracker } = setup(sending);
    tracker.handle(sendOf(250));
    tracker.forget("out");
    expect(tracker.progress.has("out")).toBe(false);
  });
});

describe("transfer rate", () => {
  it("has no rate until two samples are far enough apart", () => {
    const { tracker, clock } = setup(sending);
    tracker.handle(sendOf(0));
    clock.now = 399;
    tracker.handle(sendOf(500));
    expect(tracker.progress.get("out")?.rateBps).toBeUndefined();
  });

  it("measures bytes per second between samples", () => {
    const { tracker, clock } = setup(sending);
    tracker.handle(sendOf(0));
    clock.now = 500;
    tracker.handle(sendOf(1000));
    expect(tracker.progress.get("out")?.rateBps).toBe(2000);
  });

  it("smooths later samples so the figure does not jump around", () => {
    const { tracker, clock } = setup(sending);
    tracker.handle(sendOf(0));
    clock.now = 500;
    tracker.handle(sendOf(1000)); // 2000 B/s
    clock.now = 1000;
    tracker.handle(sendOf(1500)); // 1000 B/s now
    expect(tracker.progress.get("out")?.rateBps).toBeCloseTo(2000 * 0.6 + 1000 * 0.4);
  });

  it("keeps the last rate between samples and when the byte count steps back", () => {
    const { tracker, clock } = setup(sending);
    tracker.handle(sendOf(0));
    clock.now = 500;
    tracker.handle(sendOf(1000));
    clock.now = 600;
    tracker.handle(sendOf(1100));
    expect(tracker.progress.get("out")?.rateBps).toBe(2000);
    // A retried file restarts its count: a negative rate is not a rate.
    clock.now = 1200;
    tracker.handle(sendOf(200));
    expect(tracker.progress.get("out")?.rateBps).toBe(2000);
  });

  it("starts measuring afresh for a transfer that was forgotten", () => {
    const { tracker, clock } = setup(sending);
    tracker.handle(sendOf(0));
    clock.now = 500;
    tracker.handle(sendOf(1000));
    tracker.forget("out");
    clock.now = 5000;
    tracker.handle(sendOf(10));
    expect(tracker.progress.get("out")?.rateBps).toBeUndefined();
  });
});

describe("the shared indicator for peers without message IDs (LanDrop 1.8)", () => {
  const legacy = (extra: Partial<TransferProgress>): TransferProgress => ({
    direction: "receive",
    phase: "transferring",
    ...extra,
  });

  it("shows the transfer under way and clears when it ends", () => {
    const { tracker } = setup();
    tracker.handle(legacy({ phase: "start", total_bytes: 100 }));
    tracker.handle(legacy({ received_bytes: 40, total_bytes: 100, current_file: "a/b.txt" }));
    expect(tracker.legacy).toEqual({
      direction: "receive",
      bytes: 40,
      total: 100,
      currentFile: "a/b.txt",
    });
    expect(tracker.progress.size).toBe(0);

    tracker.handle(legacy({ phase: "done" }));
    expect(tracker.legacy).toBeNull();
  });

  it("clears on failure too", () => {
    const { tracker } = setup();
    tracker.handle(legacy({ received_bytes: 40 }));
    tracker.handle(legacy({ phase: "error" }));
    expect(tracker.legacy).toBeNull();
  });

  it("is not cleared by the end of a transfer in the other direction", () => {
    const { tracker } = setup();
    tracker.handle(legacy({ direction: "send", sent_bytes: 10, total_bytes: 50 }));
    tracker.handle(legacy({ direction: "receive", phase: "done" }));
    expect(tracker.legacy).toMatchObject({ direction: "send", bytes: 10 });
  });
});

describe("whether anything is in flight", () => {
  it("is receiving from the first to the last event of every incoming batch", () => {
    const { tracker } = setup();
    const batch = { direction: "receive", message_id: "a", peer_id: "laptop" } as const;
    tracker.handle({ ...batch, phase: "start" });
    tracker.handle({ ...batch, message_id: "b", phase: "start" });
    tracker.handle({ ...batch, phase: "done" });
    expect(tracker.receiving).toBe(true);
    tracker.handle({ ...batch, message_id: "b", phase: "error" });
    expect(tracker.receiving).toBe(false);
    expect(tracker.busy).toBe(false);
  });

  it("does not count below zero when an end arrives without its start", () => {
    const { tracker } = setup();
    tracker.handle({ direction: "receive", phase: "done" });
    tracker.handle({ direction: "receive", phase: "start" });
    expect(tracker.receiving).toBe(true);
  });

  it("is sending while any send is in flight, and drops that send's progress at its end", () => {
    const { tracker } = setup(sending);
    tracker.sendStarted();
    tracker.sendStarted();
    tracker.handle(sendOf(250));
    tracker.sendEnded("out");
    expect(tracker.sending).toBe(true);
    expect(tracker.progress.has("out")).toBe(false);
    tracker.sendEnded("other");
    tracker.sendEnded("spurious");
    expect(tracker.sending).toBe(false);
    expect(tracker.busy).toBe(false);
  });
});
