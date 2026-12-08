/**
 * The large-history scene: `?demo&scene=large` puts ten thousand older
 * messages in front of the Pixel conversation, so how a long conversation
 * opens, scrolls and takes a new message can be measured in a browser. Pure
 * data, deterministic: the same page every time.
 *
 * The newest of them quotes the oldest, so a click on that quote reveals a
 * message ten thousand rows away.
 */
import type { MessageEntry } from "$lib/state/model";
import { DEMO_PICTURES } from "./assets";
import { PEERS, type DemoWorld } from "./seed";

export const LARGE_HISTORY = 10_000;

/** The first and the last of the large history, for a scene or a script to address. */
export const LARGE_MESSAGES = {
  oldest: "large-00000",
  newest: `large-${String(LARGE_HISTORY - 1).padStart(5, "0")}`,
} as const;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const LINES = [
  "On my way",
  "Sounds good 👍",
  "Can you send me the file from this morning?",
  "Just landed, will call you in ten",
  "The build is green again, the flaky test was the clock",
  "Lunch?",
  "I moved the photos into the shared folder, the ones from the trip are in their own subfolder now",
  "Thanks!",
  "Did the printer ever come back online? Mine still shows it as offline, and the queue has three jobs in it",
  "ok",
  "Running late, start without me",
  "Here's the link: https://example.org/notes/meeting",
  "Quick recap so it's written down somewhere: the router was handing out addresses from two pools, which is why the laptop kept dropping off the list. Everything is on one subnet now and the NAS has a reserved address.",
  "🎉🎉",
  "Let me check and get back to you",
  "Run `pnpm test` before you push, please",
] as const;

const CODE =
  "Like this:\n```ts\nexport function clamp(value: number, min: number, max: number) {\n" +
  "  return Math.min(Math.max(value, min), max);\n}\n```";

const REACTIONS = ["👍", "❤️", "😂", "🔥"] as const;

const id = (index: number) => `large-${String(index).padStart(5, "0")}`;

/**
 * `count` messages with the Pixel, oldest first, the newest a day before
 * `before`. They come in bursts of a few minutes, a few bursts a day, so the
 * list has groups and a date separator every forty or so messages.
 */
export function largeHistory(before: Date, count = LARGE_HISTORY): MessageEntry[] {
  const messages: MessageEntry[] = [];
  let time = before.getTime() - 24 * HOUR;
  for (let index = count - 1; index >= 0; index -= 1) {
    // A new burst every eight messages, hours after the one before it.
    time -= index % 8 === 0 ? (3 + (index % 5)) * HOUR : (1 + (index % 3)) * MINUTE;
    const sent = Math.floor(index / 3) % 2 === 0;
    const message: MessageEntry = {
      id: id(index),
      peerId: PEERS.pixel,
      direction: sent ? "sent" : "received",
      text: index % 97 === 0 ? CODE : LINES[(index * 7) % LINES.length],
      timestamp: new Date(time).toISOString(),
    };
    if (sent) message.status = "delivered";
    if (index % 25 === 0) {
      const path = DEMO_PICTURES[index % DEMO_PICTURES.length];
      message.attachments = [
        { name: path.split("\\").pop() ?? path, path, size: "2.4 MB", type: "image" },
      ];
    }
    if (index % 31 === 0) message.reactions = { theirs: REACTIONS[index % REACTIONS.length] };
    if (index % 500 === 0) message.starred = true;
    if (index % 41 === 0 && index > 20) {
      message.replyTo = id(index - 20);
      message.replyPreview = LINES[((index - 20) * 7) % LINES.length];
    }
    messages.push(message);
  }
  messages.reverse();
  const newest = messages.at(-1);
  if (newest && count > 1) {
    newest.text = "Found it — this is where the whole thing started";
    newest.replyTo = LARGE_MESSAGES.oldest;
    newest.replyPreview = messages[0].text;
  }
  return messages;
}

/** The world, with the large history in front of the Pixel conversation when the page asks for it. */
export function withLargeHistory(world: DemoWorld, search: string): DemoWorld {
  if (new URLSearchParams(search).get("scene") !== "large") return world;
  const first = world.messages.find((message) => message.peerId === PEERS.pixel);
  const before = first ? new Date(first.timestamp) : new Date();
  const messages = [...largeHistory(before), ...world.messages].sort((a, b) =>
    a.timestamp.localeCompare(b.timestamp),
  );
  return { ...world, messages };
}
