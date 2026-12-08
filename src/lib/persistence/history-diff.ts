/**
 * What changed between two versions of the message list, for the history
 * database. The reducers return a new list for every change and keep each
 * unchanged entry as the very same object, so a change is found by identity
 * alone, without looking inside a message: an entry that is not the object it
 * was is new or replaced (an upsert), and an id that is gone is a delete.
 * Order is not a change; the database orders by timestamp.
 */
import type { MessageEntry } from "$lib/state/model";

export interface HistoryChange {
  upserts: MessageEntry[];
  deletes: string[];
}

export function diffMessages(
  previous: readonly MessageEntry[],
  next: readonly MessageEntry[],
): HistoryChange {
  if (previous === next) return { upserts: [], deletes: [] };

  // Most changes touch one place: an arrival at the end, one message
  // replaced or removed. The entries before and after it are the same
  // objects at the same places and need no lookup.
  let start = 0;
  const shorter = Math.min(previous.length, next.length);
  while (start < shorter && previous[start] === next[start]) start += 1;
  let previousEnd = previous.length;
  let nextEnd = next.length;
  while (
    previousEnd > start &&
    nextEnd > start &&
    previous[previousEnd - 1] === next[nextEnd - 1]
  ) {
    previousEnd -= 1;
    nextEnd -= 1;
  }

  const before = new Map<string, MessageEntry>();
  for (let index = start; index < previousEnd; index += 1) {
    before.set(previous[index].id, previous[index]);
  }
  const upserts: MessageEntry[] = [];
  for (let index = start; index < nextEnd; index += 1) {
    const entry = next[index];
    if (before.get(entry.id) !== entry) upserts.push(entry);
    before.delete(entry.id);
  }
  if (before.size > 0) {
    // Ids are unique, so a removed id is nowhere else in the list. That is
    // checked all the same: deleting a message that is still shown loses it.
    for (let index = 0; index < start; index += 1) before.delete(next[index].id);
    for (let index = nextEnd; index < next.length; index += 1) before.delete(next[index].id);
  }
  return { upserts, deletes: [...before.keys()] };
}
