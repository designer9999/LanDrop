/**
 * About how tall a message will be, before it is on the page: enough to tell
 * how many of them fill the view. It leans to the low side. Too low makes a
 * few messages early that could have waited; too high leaves the top of the
 * view empty for a frame.
 */
import { appValues } from "$lib/design/tokens";
import type { MessageEntry } from "$lib/state/model";

/** A bubble with one line in it, and each further line (body-large). */
const ROW = appValues["timeline-row-min-height"].dp;
const LINE = 24;
/** Characters on a line of a bubble at its widest. */
const LINE_CHARACTERS = 70;
/** No view is taller than what this many characters or lines need. */
const ENOUGH = 20_000;
/** A line of a code block (body-medium), which does not wrap, and the height the block scrolls in. */
const CODE_LINE = 20;
const CODE = appValues["log-max-height"].dp;

const QUOTE = 48;
const REACTIONS = 32;
const FAILURE = 24;
const FILE = 56;
const AUDIO = 48;
/** The shape of a single picture is not known; this is a wide one. */
const PICTURE = 144;
const PICTURE_ROW = 128;

function textHeight(text: string): number {
  let height = 0;
  const parts = text.slice(0, ENOUGH).split("```");
  for (const [index, part] of parts.entries()) {
    const lines = part.trim().split("\n");
    // Between two marks is a code block; a mark with none after it is only text.
    if (index % 2 === 1 && index < parts.length - 1) {
      height += Math.min(CODE, lines.length * CODE_LINE);
    } else if (part.trim()) {
      for (const line of lines)
        height += Math.max(1, Math.ceil(line.length / LINE_CHARACTERS)) * LINE;
    }
  }
  return Math.max(LINE, height);
}

export function estimateHeight(message: MessageEntry): number {
  if (message.deleted) return ROW;
  // Attachments on their own have the time at their end and no line below them.
  let height = message.text || !message.attachments?.length ? ROW : ROW - LINE;
  if (message.text) height += textHeight(message.text) - LINE;
  if (message.replyTo) height += QUOTE;
  if (message.reactions) height += REACTIONS;
  if (message.status === "failed") height += FAILURE;
  let pictures = 0;
  for (const { type } of message.attachments ?? []) {
    if (type === "image" || type === "video") pictures += 1;
    else height += type === "audio" ? AUDIO : FILE;
  }
  if (pictures === 1) height += PICTURE;
  else if (pictures > 1) height += PICTURE_ROW * Math.min(2, Math.ceil(pictures / 2));
  return height;
}
