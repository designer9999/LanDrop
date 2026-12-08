/**
 * A 50,000-message history, as the history database hands it over: how long
 * it takes to get from the bytes to a conversation on screen, and what one
 * more message costs then. The budgets are several times what is measured, to
 * catch a change that makes either grow out of proportion, not to time a run.
 */
import { describe, expect, it } from "vitest";
import { buildTimeline } from "$lib/chat/timeline";
import { HistoryWriter } from "$lib/persistence/history-writer";
import { sanitizeMessages } from "$lib/persistence/sanitize";
import { exportAppState, hydrateAppState } from "$lib/persistence/snapshot";
import { AppState } from "./app-state.svelte";

const MESSAGES = 50_000;
const PEERS = Array.from({ length: 20 }, (_, index) => `${String(index).padStart(8, "0")}-peer`);

/** Ordinary chat: a line of text each, every tenth with a photo, a few reactions. */
function storedHistory(): string {
  const messages = Array.from({ length: MESSAGES }, (_, index) => {
    const message: Record<string, unknown> = {
      id: `${String(index).padStart(8, "0")}-4b6e-4c1a-9f0e-2d7c5a1b3e9f`,
      peerId: PEERS[index % PEERS.length],
      direction: index % 3 === 0 ? "sent" : "received",
      text: `Message ${index}: a line of ordinary chat text, about eighty characters long.`,
      timestamp: new Date(Date.UTC(2025, 0, 1) + index * 60_000).toISOString(),
    };
    if (index % 3 === 0) message.status = "delivered";
    if (index % 10 === 0) {
      message.attachments = [
        {
          name: `IMG_${index}.jpg`,
          path: `C:\\Users\\me\\Downloads\\IMG_${index}.jpg`,
          type: "image",
        },
      ];
    }
    if (index % 50 === 0) message.reactions = { theirs: "👍" };
    return message;
  });
  return JSON.stringify({ messages, imported: true, quarantined: null });
}

function time<T>(run: () => T): [T, number] {
  const started = performance.now();
  const result = run();
  return [result, performance.now() - started];
}

describe("a history of 50,000 messages", () => {
  it("loads and opens a conversation quickly, and takes a new message in stride", async () => {
    const payload = storedHistory();
    const app = new AppState();

    const [parsed, parseMs] = time(() => JSON.parse(payload) as { messages: unknown[] });
    const [messages, sanitizeMs] = time(() => sanitizeMessages(parsed.messages));
    const [, hydrateMs] = time(() =>
      hydrateAppState(app, exportAppState(new AppState()), messages),
    );
    const [conversations, listMs] = time(() => app.conversations);
    const [timeline, openMs] = time(() => {
      app.setActiveDevice(PEERS[0]);
      return buildTimeline(app.messages.forPeer(PEERS[0]), {
        unreadAfter: app.readMarkers.unreadAfter,
      });
    });

    const writes: number[] = [];
    const history = new HistoryWriter({
      apply: async (upserts, deletes) => void writes.push(upserts.length + deletes.length),
      onError: () => {},
    });
    history.begin();
    app.messages.onChanged = (previous, next) => history.record(previous, next);
    const arrive = (id: string) =>
      time(() => {
        app.messages.receiveText({ peerId: PEERS[0], text: "one more", id });
        void app.conversations;
        void app.messages.forPeer(PEERS[0]);
        void app.messages.get(id);
      })[1];
    // The first one also pays for compiling the code it runs.
    arrive("warm-up");
    const arrivalMs = arrive("new");
    await history.flush();

    expect(messages).toHaveLength(MESSAGES);
    expect(conversations).toHaveLength(PEERS.length);
    expect(timeline.length).toBeGreaterThanOrEqual(MESSAGES / PEERS.length);
    // Only the new messages are written, not the history around them.
    expect(writes).toEqual([2]);

    const loadMs = parseMs + sanitizeMs + hydrateMs + listMs + openMs;
    console.info(
      `50,000 messages (${(payload.length / 1e6).toFixed(1)} MB): parse ${parseMs.toFixed(0)} ms, ` +
        `sanitize ${sanitizeMs.toFixed(0)} ms, hydrate ${hydrateMs.toFixed(0)} ms, ` +
        `conversation list ${listMs.toFixed(0)} ms, open one (${timeline.length} rows) ` +
        `${openMs.toFixed(0)} ms; one arrival ${arrivalMs.toFixed(1)} ms`,
    );
    expect(loadMs).toBeLessThan(1500);
    expect(arrivalMs).toBeLessThan(250);
  });
});
