/** Conversation timeline layout: date separators, unread divider, bubble grouping. */
import type { MessageEntry } from "$lib/state/model";

export type BubblePosition = "solo" | "first" | "middle" | "last";

export type TimelineItem =
  | { kind: "date"; key: string; label: string }
  | { kind: "unread"; key: string; count: number }
  | { kind: "message"; key: string; message: MessageEntry; position: BubblePosition };

/** Messages further apart than this start a new visual group. */
const GROUP_GAP_MS = 5 * 60 * 1000;

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/**
 * Date and time formats in the user's locale, each made once, when first
 * used: `toLocale…String` builds a new formatter on every call, and every
 * bubble on the page formats its time.
 */
function formatter(options: Intl.DateTimeFormatOptions): (date: Date) => string {
  let format: Intl.DateTimeFormat | undefined;
  return (date) => (format ??= new Intl.DateTimeFormat(undefined, options)).format(date);
}
const time = formatter({ hour: "2-digit", minute: "2-digit" });
const weekday = formatter({ weekday: "long" });
const weekdayShort = formatter({ weekday: "short" });
const dayAndMonth = formatter({ day: "numeric", month: "long" });
const dayAndMonthShort = formatter({ day: "numeric", month: "short" });
const fullDate = formatter({ day: "numeric", month: "long", year: "numeric" });

export function dateLabel(date: Date, now: Date = new Date()): string {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays > 1 && diffDays < 7) return weekday(date);
  return date.getFullYear() === now.getFullYear() ? dayAndMonth(date) : fullDate(date);
}

function joins(a: MessageEntry | undefined, b: MessageEntry | undefined): boolean {
  if (!a || !b) return false;
  if (a.direction !== b.direction || a.peerId !== b.peerId) return false;
  const ta = Date.parse(a.timestamp);
  const tb = Date.parse(b.timestamp);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return true;
  if (dayKey(new Date(ta)) !== dayKey(new Date(tb))) return false;
  return Math.abs(tb - ta) <= GROUP_GAP_MS;
}

/** A received message newer than the last-read time. */
function isUnread(message: MessageEntry, unreadAfter: string | undefined): boolean {
  return (
    unreadAfter !== undefined && message.direction === "received" && message.timestamp > unreadAfter
  );
}

/** Index of the first unread message, -1 when there is none. */
export function firstUnreadIndex(
  messages: readonly MessageEntry[],
  unreadAfter: string | undefined,
): number {
  return unreadAfter ? messages.findIndex((message) => isUnread(message, unreadAfter)) : -1;
}

/**
 * Build the rendered timeline. `unreadAfter` is the conversation's last-read
 * time when it was opened; the divider sits before the first newer message.
 *
 * `start` and `end` lay out only that run of the list (the render window).
 * Its edges are grouped with the messages around it, its first message gets
 * the separator of its day, and the divider counts the unread messages of the
 * whole list but is placed only when the first of them is in the run.
 */
export function buildTimeline(
  messages: readonly MessageEntry[],
  options: { unreadAfter?: string; now?: Date; start?: number; end?: number } = {},
): TimelineItem[] {
  const items: TimelineItem[] = [];
  const now = options.now ?? new Date();
  // A day can come up more than once when the clock went backwards between
  // messages; later separators get a numbered key so every key stays unique.
  const separatorsPerDay = new Map<string, number>();
  let lastDay = "";
  const { unreadAfter } = options;
  const firstUnread = firstUnreadIndex(messages, unreadAfter);
  let unreadTotal = 0;
  if (firstUnread >= 0) {
    for (let index = firstUnread; index < messages.length; index += 1) {
      if (isUnread(messages[index], unreadAfter)) unreadTotal += 1;
    }
  }
  const start = Math.max(0, options.start ?? 0);
  const end = Math.min(messages.length, options.end ?? messages.length);

  for (let index = start; index < end; index += 1) {
    const message = messages[index];
    const at = new Date(message.timestamp);
    const valid = Number.isFinite(at.getTime());
    const key = valid ? dayKey(at) : "";
    if (valid && key !== lastDay) {
      const earlier = separatorsPerDay.get(key) ?? 0;
      separatorsPerDay.set(key, earlier + 1);
      items.push({
        kind: "date",
        key: earlier ? `date-${key}-${earlier}` : `date-${key}`,
        label: dateLabel(at, now),
      });
      lastDay = key;
    }
    if (index === firstUnread) {
      items.push({ kind: "unread", key: "unread", count: unreadTotal });
    }
    const prev = messages[index - 1];
    const next = messages[index + 1];
    const withPrev = joins(prev, message);
    const withNext = joins(message, next);
    const position: BubblePosition =
      withPrev && withNext ? "middle" : withPrev ? "last" : withNext ? "first" : "solo";
    items.push({ kind: "message", key: message.id, message, position });
  }

  return items;
}

function sameItem(a: TimelineItem, b: TimelineItem): boolean {
  if (a.kind === "message" && b.kind === "message") {
    return a.message === b.message && a.position === b.position;
  }
  if (a.kind === "date" && b.kind === "date") return a.label === b.label;
  if (a.kind === "unread" && b.kind === "unread") return a.count === b.count;
  return false;
}

/**
 * `next`, with the item from `previous` in place of every one that is the
 * same: the same message at the same grouping, the same day, the same count.
 * A row whose item is the very same object is left alone when the timeline is
 * built again, so a change (an arrival, a step of the render window) updates
 * the rows it touched and not every row on the page.
 */
export function keepUnchanged(
  previous: readonly TimelineItem[],
  next: TimelineItem[],
): TimelineItem[] {
  if (previous.length === 0) return next;
  const byKey = new Map(previous.map((item) => [item.key, item]));
  return next.map((item) => {
    const earlier = byKey.get(item.key);
    return earlier && sameItem(earlier, item) ? earlier : item;
  });
}

/** What a message list contained the last time it was looked at. */
export interface ArrivalState {
  ids: ReadonlySet<string>;
  filtered: boolean;
}

/**
 * Messages that arrived since `previous`: those whose id was not in the list
 * before. By identity, not by length: a deletion, or the step from a filtered
 * list back to the full one, changes the count without anything arriving. A
 * filtered list reports nothing, and neither does the first look after the
 * filter is lifted.
 */
export function trackArrivals(
  previous: ArrivalState | null,
  messages: readonly MessageEntry[],
  filtered: boolean,
): { state: ArrivalState; added: MessageEntry[] } {
  const state: ArrivalState = { ids: new Set(messages.map((m) => m.id)), filtered };
  if (!previous || previous.filtered || filtered) return { state, added: [] };
  return { state, added: messages.filter((m) => !previous.ids.has(m.id)) };
}

export function formatTime(timestamp: string): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  return time(date);
}

/** Compact relative time for conversation lists: "14:05", "Yesterday", "Mon", "12 Mar". */
export function formatListTime(timestamp: string, now: Date = new Date()): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  const label = dateLabel(date, now);
  if (label === "Today") return formatTime(timestamp);
  if (label === "Yesterday") return label;
  const diffDays = (now.getTime() - date.getTime()) / 86_400_000;
  return diffDays < 7 ? weekdayShort(date) : dayAndMonthShort(date);
}
