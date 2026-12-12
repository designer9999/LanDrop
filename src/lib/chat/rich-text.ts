/**
 * Tokenise message text into plain text, links, inline code and fenced code
 * blocks. Rendering stays text-only (no HTML injection): components map each
 * token to elements, so a peer can never smuggle markup into the webview.
 * The same tokens give a message's one-line plain text for previews, and the
 * segments a search marks.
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

/** A fence mark and its language, left in text by a fence that was never closed. */
const STRAY_FENCE = /```[\w+#.-]*/g;

/**
 * A message's text as a reader sees it, on one line: code fences with their
 * language and the backticks of inline code are dropped (a code block keeps
 * its own), and whitespace runs become one space. For previews: a reply
 * quote, the composer's banner, the conversation list, a notification.
 */
export function plainText(text: string): string {
  return tokenizeMessage(text)
    .map((token) => {
      if (token.type === "text") return token.value.replace(STRAY_FENCE, " ");
      return token.type === "codeblock" ? ` ${token.value} ` : token.value;
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

/** A stretch of a token's text, and whether it matches the search. */
export interface Segment {
  text: string;
  match: boolean;
}

export type MarkedToken = RichToken & { segments: Segment[] };

/** Range of a match in a run of text, end exclusive. */
type Range = readonly [start: number, end: number];

/**
 * `source` lower-cased, with the source position each lower-cased code unit
 * came from. Lower-casing can lengthen a character ("İ" becomes two units),
 * so matches are found in the folded text and cut from the original.
 */
function fold(source: string) {
  const units: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let index = 0;
  for (const char of source) {
    const lower = char.toLowerCase();
    const next = index + char.length;
    for (let unit = 0; unit < lower.length; unit += 1) {
      starts.push(index);
      ends.push(next);
    }
    units.push(lower);
    index = next;
  }
  return { text: units.join(""), starts, ends };
}

/** Every non-overlapping match of `needle` (already lower-cased) in `source`, ignoring case. */
function findMatches(source: string, needle: string): Range[] {
  const folded = fold(source);
  const ranges: Range[] = [];
  for (let at = folded.text.indexOf(needle); at >= 0;) {
    ranges.push([folded.starts[at], folded.ends[at + needle.length - 1]]);
    at = folded.text.indexOf(needle, at + needle.length);
  }
  return ranges;
}

/**
 * Split each token's text into matching and other segments. Text, links and
 * inline code read as one run, so a match can cross from one into the next;
 * a code block is a run of its own. Segments are text, never markup.
 */
export function markMatches(tokens: readonly RichToken[], query: string): MarkedToken[] {
  const needle = query.toLowerCase();
  const marked: MarkedToken[] = [];
  let run: RichToken[] = [];

  const flush = () => {
    if (run.length === 0) return;
    const ranges = needle ? findMatches(run.map((token) => token.value).join(""), needle) : [];
    let offset = 0;
    let first = 0;
    for (const token of run) {
      const end = offset + token.value.length;
      // Ranges are in order: skip those that ended before this token.
      while (first < ranges.length && ranges[first][1] <= offset) first += 1;
      const segments: Segment[] = [];
      let cursor = offset;
      for (let index = first; index < ranges.length && ranges[index][0] < end; index += 1) {
        const start = Math.max(ranges[index][0], offset);
        const stop = Math.min(ranges[index][1], end);
        if (start > cursor) {
          segments.push({ text: token.value.slice(cursor - offset, start - offset), match: false });
        }
        segments.push({ text: token.value.slice(start - offset, stop - offset), match: true });
        cursor = stop;
      }
      if (cursor < end || segments.length === 0) {
        segments.push({ text: token.value.slice(cursor - offset), match: false });
      }
      marked.push({ ...token, segments });
      offset = end;
    }
    run = [];
  };

  for (const token of tokens) {
    if (token.type === "codeblock") {
      flush();
      run = [token];
      flush();
    } else {
      run.push(token);
    }
  }
  flush();
  return marked;
}

/** Whether a search for `query` marks anything in the text a reader sees. */
export function textMatches(text: string, query: string): boolean {
  if (!query) return false;
  return markMatches(tokenizeMessage(text), query).some((token) =>
    token.segments.some((segment) => segment.match),
  );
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

/** Plain text remains available while the highlighter loads or if it fails. */
export function highlight(lang: string, code: string) {
  return (node: HTMLElement) => {
    let cancelled = false;
    node.textContent = code;
    loadHighlighter()
      .then((hljs) => {
        if (cancelled) return;
        node.textContent = code;
        node.removeAttribute("data-highlighted");
        node.className = lang && hljs.getLanguage(lang) ? `language-${lang}` : "";
        hljs.highlightElement(node);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  };
}
