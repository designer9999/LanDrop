import { describe, expect, it } from "vitest";
import { animatedGlyph, EMOJI_PACK, insertEmoji, QUICK_REACTIONS } from "./emoji";
import { isEmojiOnly } from "./rich-text";

describe("animated emoji", () => {
  it("can display each quick reaction and standalone choice as plain message text", () => {
    for (const emoji of [...EMOJI_PACK, ...QUICK_REACTIONS]) {
      expect(isEmojiOnly(emoji)).toBe(true);
      expect(animatedGlyph(" " + emoji + "\n")).toBe(emoji);
    }
    expect(animatedGlyph("❤")).toBe("❤️");
  });

  it("leaves other emoji, prose, and combinations intact", () => {
    for (const text of ["🪼", "Hi 😊", "😊😊", "👍🏽", "", "constructor", "__proto__"]) {
      expect(animatedGlyph(text)).toBeUndefined();
    }
  });

  it("retains surrounding text and positions the caret after the inserted UTF-16 sequence", () => {
    expect(insertEmoji("👋there", "😂", 2)).toEqual({ text: "👋😂there", caret: 4 });
    expect(insertEmoji("I like this", "❤️", 2, 6)).toEqual({ text: "I ❤️ this", caret: 4 });
    expect(insertEmoji("", "✨")).toEqual({ text: "✨", caret: 1 });
  });
});
