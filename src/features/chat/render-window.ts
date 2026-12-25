/**
 * The render window of a conversation: which run of its messages is on the
 * page. A conversation can hold tens of thousands of messages, and a bubble
 * costs time to create, so the list shows the newest few dozen and adds more
 * as scrolling nears either end of what is shown, letting the far end go past
 * a maximum. Of those few dozen, the ones in view are made first and painted,
 * and the others a few at a time after that. Rows keep their natural heights
 * and the scroller its native scrolling; when rows are added or let go above
 * the view, the view is held on the row it was showing.
 *
 * The window is held by message identity (`WindowAnchor`), so a message that
 * arrives, or one deleted before the window, leaves it on the same messages.
 * Pure, so the arithmetic can be tested without a page.
 */

/** A run of messages by index into the list: `start` included, `end` not. */
export interface Range {
  start: number;
  end: number;
}

export interface WindowSizes {
  /** Messages shown when a list opens, and after a jump to the newest. */
  initial: number;
  /** Messages added when scrolling nears an end of what is shown. */
  step: number;
  /** The most messages shown at once. */
  max: number;
}

/** A message, and the index it had when the window was set: a hint, and the fallback when it is gone. */
export interface Mark {
  id: string;
  index: number;
}

/** Where the window sits, by message. */
export interface WindowAnchor {
  /** The oldest message shown; null when the list was empty. */
  first: Mark | null;
  /** The newest message shown; null while the window reaches the newest, so arrivals join it. */
  last: Mark | null;
}

/** The scroll measures of the scroller. */
export interface ScrollView {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** Room left around a message the window was moved to show. */
const room = (sizes: WindowSizes) => Math.floor(sizes.step / 2);

/** The newest messages. */
export function latestRange(count: number, sizes: WindowSizes): Range {
  return { start: Math.max(0, count - sizes.initial), end: count };
}

/**
 * The window a conversation opens on: the newest messages, or, when the first
 * unread one (`focus`, -1 for none) is older than those, the opening number
 * of messages from a little before it. Scrolling down adds the rest.
 */
export function openRange(count: number, sizes: WindowSizes, focus: number): Range {
  const latest = latestRange(count, sizes);
  if (focus < 0 || focus >= latest.start) return latest;
  const start = Math.max(0, focus - room(sizes));
  return { start, end: Math.min(count, start + sizes.initial) };
}

/** Messages kept above the first unread one on the first screen: the view starts just before it. */
const LEAD = 2;

/**
 * The part of an opening window that a view of `height` shows: from the first
 * unread message (`focus`, -1 for none) when that and what follows fill it,
 * and otherwise the newest. `heightOf` says about how tall a message is.
 */
export function firstScreen(
  range: Range,
  focus: number,
  height: number,
  heightOf: (index: number) => number,
): Range {
  if (focus >= range.start) {
    let end = focus;
    let filled = 0;
    for (; end < range.end && filled < height; end += 1) filled += heightOf(end);
    if (filled >= height) return { start: Math.max(range.start, focus - LEAD), end };
  }
  let start = range.end;
  for (let filled = 0; start > range.start && filled < height;) filled += heightOf(--start);
  return { start, end: range.end };
}

/**
 * A window grown by at most `step` messages toward `target`: older ones first,
 * then newer. The same window once it is there, and also when it is not a part
 * of the target: then something else has moved it, and it stays where it is.
 */
export function growToward(range: Range, target: Range, step: number): Range {
  if (range.start < target.start || range.end > target.end) return range;
  if (range.start > target.start) {
    return { start: Math.max(target.start, range.start - step), end: range.end };
  }
  if (range.end < target.end) {
    return { start: range.start, end: Math.min(target.end, range.end + step) };
  }
  return range;
}

/** A step of older messages added; past the maximum, the newest shown are let go. */
export function extendUp(range: Range, count: number, sizes: WindowSizes): Range {
  if (range.start <= 0) return range;
  const start = Math.max(0, range.start - sizes.step);
  return { start, end: Math.min(range.end, count, start + sizes.max) };
}

/** A step of newer messages added; past the maximum, the oldest shown are let go. */
export function extendDown(range: Range, count: number, sizes: WindowSizes): Range {
  if (range.end >= count) return range;
  const end = Math.min(count, range.end + sizes.step);
  return { start: Math.max(range.start, end - sizes.max), end };
}

/**
 * A window that shows message `index`: the same one when it does already,
 * grown toward it when that stays within the maximum, otherwise a window of
 * the opening size centred on it.
 */
export function includeIndex(
  range: Range,
  count: number,
  index: number,
  sizes: WindowSizes,
): Range {
  if (index >= range.start && index < range.end) return range;
  const start = Math.min(range.start, Math.max(0, index - room(sizes)));
  const end = Math.max(range.end, Math.min(count, index + room(sizes) + 1));
  if (end - start <= sizes.max) return { start, end };
  const centred = clamp(
    index - Math.floor(sizes.initial / 2),
    0,
    Math.max(0, count - sizes.initial),
  );
  return { start: centred, end: Math.min(count, centred + sizes.initial) };
}

/** The anchor of a window over `ids`. */
export function anchorOf(ids: readonly string[], range: Range): WindowAnchor {
  if (ids.length === 0 || range.end <= range.start) return { first: null, last: null };
  const start = clamp(range.start, 0, ids.length - 1);
  return {
    first: { id: ids[start], index: start },
    last: range.end >= ids.length ? null : { id: ids[range.end - 1], index: range.end - 1 },
  };
}

/** Where a marked message is now: by its index when it is still there, else by its id; -1 when it is gone. */
function find(ids: readonly string[], mark: Mark): number {
  return ids[mark.index] === mark.id ? mark.index : ids.indexOf(mark.id);
}

/** Where a marked message is now, or its old place when it is gone. */
function locate(ids: readonly string[], mark: Mark): number {
  const index = find(ids, mark);
  return index >= 0 ? index : clamp(mark.index, 0, ids.length - 1);
}

/**
 * The window an anchor stands for in the list as it is now. Never empty
 * while there are messages; a window that reaches the newest and lost its
 * oldest message still shows at least the opening number of messages.
 */
export function resolveAnchor(
  ids: readonly string[],
  anchor: WindowAnchor,
  sizes: WindowSizes,
): Range {
  const count = ids.length;
  if (count === 0) return { start: 0, end: 0 };
  if (!anchor.first) return latestRange(count, sizes);
  const found = find(ids, anchor.first);
  let start = found >= 0 ? found : clamp(anchor.first.index, 0, count - 1);
  if (found < 0 && !anchor.last) start = Math.min(start, latestRange(count, sizes).start);
  const end = anchor.last ? locate(ids, anchor.last) + 1 : count;
  return { start, end: Math.max(end, start + 1) };
}

/**
 * Which end of the window needs more messages: "up" when the view is within
 * one view height of the top and older messages are left out, "down" likewise
 * at the bottom for newer ones.
 */
export function edgeToExtend(view: ScrollView, range: Range, count: number): "up" | "down" | null {
  const reach = view.clientHeight;
  if (range.start > 0 && view.scrollTop < reach) return "up";
  const below = view.scrollHeight - view.scrollTop - view.clientHeight;
  if (range.end < count && below < reach) return "down";
  return null;
}

/**
 * The first of `count` rows, in order from the top, whose bottom edge is
 * below `top`: the row the view is showing at its top. -1 when there is none.
 */
export function firstVisible(count: number, bottomOf: (index: number) => number, top: number) {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (bottomOf(middle) > top) high = middle;
    else low = middle + 1;
  }
  return low < count ? low : -1;
}

/**
 * The scroll position that keeps a row where it was on screen: its top was at
 * `before` and is at `after` now that rows were added or let go above it.
 */
export function scrollAfterChange(scrollTop: number, before: number, after: number): number {
  return scrollTop + (after - before);
}
