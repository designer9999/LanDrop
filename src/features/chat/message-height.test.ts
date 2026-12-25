import { describe, expect, it } from "vitest";
import type { MessageEntry } from "$lib/state/model";
import { estimateHeight } from "./message-height";

const message = (extra: Partial<MessageEntry>): MessageEntry => ({
  id: "m",
  peerId: "p",
  direction: "received",
  text: "",
  timestamp: "2026-12-24T10:00:00.000Z",
  ...extra,
});
const height = (extra: Partial<MessageEntry>) => estimateHeight(message(extra));

describe("estimateHeight", () => {
  it("is one line for a short text, and grows with its lines", () => {
    expect(height({ text: "ok" })).toBe(42);
    expect(height({ text: "one\ntwo\nthree" })).toBe(42 + 2 * 24);
    expect(height({ text: "x".repeat(200) })).toBeGreaterThan(height({ text: "x".repeat(60) }));
  });

  it("counts what comes with the text", () => {
    const line = height({ text: "ok" });
    const image = { name: "a.jpg", path: "a.jpg", type: "image" as const };
    expect(height({ text: "ok", replyTo: "other" })).toBeGreaterThan(line);
    expect(height({ text: "ok", reactions: { theirs: "👍" } })).toBeGreaterThan(line);
    expect(height({ attachments: [image] })).toBeGreaterThan(2 * line);
    expect(height({ attachments: Array(6).fill(image) })).toBeGreaterThan(
      height({ attachments: [image] }),
    );
  });

  it("is one line for a deleted message, whatever was in it", () => {
    expect(height({ text: "a\nb\nc", deleted: true })).toBe(42);
  });

  it("counts a long code block as no more than the height it scrolls in", () => {
    const code = "```ts\n" + "x();\n".repeat(60) + "```";
    expect(height({ text: code })).toBeLessThan(400);
    expect(height({ text: `Look at this:\n${code}` })).toBe(height({ text: code }) + 24);
    // Without the closing mark it is shown as text, every line of it.
    expect(height({ text: code.slice(0, -3) })).toBeGreaterThan(1200);
  });

  it("reads no more of an enormous text than fills any view", () => {
    const enough = height({ text: "line\n".repeat(4_000) });
    expect(enough).toBeGreaterThan(4_000);
    expect(height({ text: "line\n".repeat(400_000) })).toBe(enough);
  });
});
