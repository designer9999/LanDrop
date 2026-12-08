/**
 * Tokenise message text into plain text, links, inline code and fenced code
 * blocks. Rendering stays text-only (no HTML injection): components map each
 * token to elements, so a peer can never smuggle markup into the webview.
 */
import type { HLJSApi } from "highlight.js";

let highlighter: Promise<HLJSApi> | undefined;

/**
 * highlight.js, loaded on first use and shared by chat code blocks and the
 * file preview. Nothing imports it statically, so it stays out of the startup
 * bundle until a code block is actually shown.
 */
export function loadHighlighter(): Promise<HLJSApi> {
  highlighter ??= import("highlight.js/lib/common").then(
    (module) => module.default,
    (error) => {
      // Let the next code block try again instead of caching the failure.
      highlighter = undefined;
      throw error;
    },
  );
  return highlighter;
}

export type RichToken =
  | { type: "text"; value: string }
  | { type: "link"; value: string; href: string }
  | { type: "code"; value: string }
  | { type: "codeblock"; value: string; lang: string };

const FENCE = "```";
const FENCE_LANG_CHAR = /[\w+#.-]/;
const INLINE = /`([^`\n]+)`/g;
// http(s) URLs and bare www. hosts. Trailing punctuation is trimmed below.
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
const TRAILING_PUNCTUATION = new Set(".,;:!?)]}'\"");

/**
 * Drop punctuation that follows a URL rather than belonging to it. One pass:
 * message text comes from the peer, so this must stay linear in its length.
 */
function trimUrl(raw: string): string {
  let opens = 0;
  let closes = 0;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw.charCodeAt(index);
    if (char === 40) opens += 1;
    else if (char === 41) closes += 1;
  }
  let end = raw.length;
  while (end > 0 && TRAILING_PUNCTUATION.has(raw[end - 1])) {
    if (raw[end - 1] === ")") {
      // Keep a closing parenthesis that balances one inside the URL (Wikipedia links).
      if (opens >= closes) break;
      closes -= 1;
    }
    end -= 1;
  }
  return end === raw.length ? raw : raw.slice(0, end);
}

function linkify(text: string, out: RichToken[]) {
  let last = 0;
  for (const match of text.matchAll(URL_RE)) {
    const start = match.index ?? 0;
    const url = trimUrl(match[0]);
    if (start > last) out.push({ type: "text", value: text.slice(last, start) });
    const href = url.toLowerCase().startsWith("www.") ? `https://${url}` : url;
    out.push({ type: "link", value: url, href });
    last = start + url.length;
  }
  if (last < text.length) out.push({ type: "text", value: text.slice(last) });
}

function inline(text: string, out: RichToken[]) {
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const start = match.index ?? 0;
    if (start > last) linkify(text.slice(last, start), out);
    out.push({ type: "code", value: match[1] });
    last = start + match[0].length;
  }
  if (last < text.length) linkify(text.slice(last), out);
}

/**
 * Fenced blocks are found with plain index searches, not a backtracking regex:
 * an unclosed fence followed by a long run of text must not cost quadratic time.
 */
export function tokenizeMessage(text: string): RichToken[] {
  const out: RichToken[] = [];
  let last = 0;
  let from = 0;
  for (;;) {
    const open = text.indexOf(FENCE, from);
    if (open < 0) break;
    // ```lang, optional spaces, one optional newline, then the body up to the next fence.
    let body = open + FENCE.length;
    while (body < text.length && FENCE_LANG_CHAR.test(text[body])) body += 1;
    const lang = text.slice(open + FENCE.length, body);
    while (text[body] === " " || text[body] === "\t") body += 1;
    if (text[body] === "\n") body += 1;
    const close = text.indexOf(FENCE, body);
    // Unclosed: no later fence can close either, so the rest is ordinary text.
    if (close < 0) break;
    if (open > last) inline(text.slice(last, open).replace(/\n$/, ""), out);
    out.push({ type: "codeblock", lang, value: text.slice(body, close).replace(/\n$/, "") });
    from = close + FENCE.length;
    last = text[from] === "\n" ? from + 1 : from;
  }
  if (last < text.length) inline(text.slice(last), out);
  return out.filter((token) => token.type !== "text" || token.value.length > 0);
}

/** A message made only of emoji (up to three) is shown larger, like most messengers. */
export function isEmojiOnly(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 24) return false;
  const stripped = trimmed.replace(/\s/g, "");
  if (!/^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\u200d|\ufe0f)+$/u.test(stripped)) {
    return false;
  }
  const segments = [
    ...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(stripped),
  ];
  return segments.length > 0 && segments.length <= 3 && !/^[\d#*]+$/.test(stripped);
}
