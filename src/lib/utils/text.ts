/**
 * Strings that cross to the backend must hold whole characters. A JavaScript
 * string can end in half of one (a UTF-16 surrogate without its partner) when
 * it is cut by length; JSON.stringify writes that half as an escape which the
 * backend's JSON parser refuses, so the whole command fails: a send, or every
 * write of the message history.
 */

/** A UTF-16 surrogate without its partner. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** `text` with every half character replaced by U+FFFD, as a decoder would. */
export function wellFormed(text: string): string {
  return text.replace(LONE_SURROGATE, "�");
}

/** At most `max` UTF-16 units of `text`, never ending in half a character. */
export function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  const splitsPair = last >= 0xd800 && last <= 0xdbff;
  return text.slice(0, splitsPair ? max - 1 : max);
}
