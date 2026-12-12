/** Plain Unicode on the wire. Animation and drawing stay on this device. */
export const EMOJI = {
  "😁": ["Grin", "bounce"],
  "😂": ["Tears of joy", "laugh"],
  "😍": ["Heart eyes", "beat"],
  "😎": ["Cool", "sway"],
  "😉": ["Wink", "sway"],
  "😮": ["Surprised", "bounce"],
  "🥺": ["Pleading", "sway"],
  "😭": ["Crying", "laugh"],
  "😅": ["Nervous laugh", "laugh"],
  "😊": ["Smiling", "bounce"],
  "❤️": ["Heart", "beat"],
  "🔥": ["Fire", "flicker"],
  "✨": ["Sparkles", "flicker"],
  "🎉": ["Celebrate", "bounce"],
  "🚀": ["Rocket", "launch"],
  "👍": ["Thumbs up", "bounce"],
  "👎": ["Thumbs down", "sway"],
  "🙏": ["Thank you", "beat"],
  "👏": ["Clap", "laugh"],
  "👋": ["Wave", "sway"],
  "💯": ["Hundred", "beat"],
  "🎯": ["On target", "launch"],
  "⚡": ["Lightning", "flicker"],
  "✅": ["Done", "bounce"],
  "💧": ["LanDrop", "bounce"],
} as const;

export type AnimatedGlyph = keyof typeof EMOJI;
export const EMOJI_PACK = Object.keys(EMOJI) as AnimatedGlyph[];
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "🙏", "🔥"] satisfies AnimatedGlyph[];

export function animatedGlyph(text: string): AnimatedGlyph | undefined {
  const glyph = text.trim();
  if (glyph === "❤") return "❤️";
  return Object.hasOwn(EMOJI, glyph) ? (glyph as AnimatedGlyph) : undefined;
}

/** Substitute the selected range, or insert at the caret, using textarea UTF-16 offsets. */
export function insertEmoji(text: string, emoji: string, start = text.length, end = start) {
  return { text: text.slice(0, start) + emoji + text.slice(end), caret: start + emoji.length };
}
