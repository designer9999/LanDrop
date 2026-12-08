import { describe, expect, it } from "vitest";
import { isEmojiOnly, markMatches, plainText, textMatches, tokenizeMessage } from "./rich-text";

describe("tokenizeMessage", () => {
  it("links URLs and trims trailing punctuation", () => {
    expect(tokenizeMessage("see https://example.com/a, ok")).toEqual([
      { type: "text", value: "see " },
      { type: "link", value: "https://example.com/a", href: "https://example.com/a" },
      { type: "text", value: ", ok" },
    ]);
  });

  it("keeps balanced parentheses inside links", () => {
    const [, link] = tokenizeMessage("x https://en.wikipedia.org/wiki/Foo_(bar)");
    expect(link).toMatchObject({ href: "https://en.wikipedia.org/wiki/Foo_(bar)" });
  });

  it("leaves an unbalanced closing parenthesis and other trailing punctuation outside the link", () => {
    expect(tokenizeMessage("(see https://en.wikipedia.org/wiki/Foo_(bar)).")).toEqual([
      { type: "text", value: "(see " },
      {
        type: "link",
        value: "https://en.wikipedia.org/wiki/Foo_(bar)",
        href: "https://en.wikipedia.org/wiki/Foo_(bar)",
      },
      { type: "text", value: ")." },
    ]);
    expect(tokenizeMessage("https://example.com/a)]}!?")[0]).toMatchObject({
      href: "https://example.com/a",
    });
    expect(tokenizeMessage("https://example.com/(a)(b))")[0]).toMatchObject({
      href: "https://example.com/(a)(b)",
    });
  });

  it("stays linear on a megabyte of closing parentheses after a URL", () => {
    const tail = ")".repeat(1024 * 1024);
    const started = performance.now();
    const tokens = tokenizeMessage(`http://x${tail}`);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(tokens).toEqual([
      { type: "link", value: "http://x", href: "http://x" },
      { type: "text", value: tail },
    ]);
  });

  it("stays linear on an unclosed code fence followed by a megabyte of text", () => {
    for (const filler of ["a", " ", "`x"]) {
      const hostile = "```" + filler.repeat((1024 * 1024) / filler.length);
      const started = performance.now();
      const tokens = tokenizeMessage(hostile);
      expect(performance.now() - started).toBeLessThan(1000);
      expect(tokens.some((token) => token.type === "codeblock")).toBe(false);
    }
  });

  it("reads the language, optional spaces and one newline after a fence", () => {
    expect(tokenizeMessage("a\n```c++ \nint x;\n```\nb")).toEqual([
      { type: "text", value: "a" },
      { type: "codeblock", lang: "c++", value: "int x;" },
      { type: "text", value: "b" },
    ]);
    expect(tokenizeMessage("```one``` and ```\ntwo\n```")).toEqual([
      { type: "codeblock", lang: "one", value: "" },
      { type: "text", value: " and " },
      { type: "codeblock", lang: "", value: "two" },
    ]);
    expect(tokenizeMessage("````` not a block")).toEqual([
      { type: "text", value: "````` not a block" },
    ]);
  });

  it("upgrades bare www links to https", () => {
    expect(tokenizeMessage("www.example.org")[0]).toEqual({
      type: "link",
      value: "www.example.org",
      href: "https://www.example.org",
    });
  });

  it("extracts inline code and fenced blocks without linking inside them", () => {
    expect(tokenizeMessage("run `npm i` then\n```ts\nconst u = 'https://x.y';\n```\ndone")).toEqual(
      [
        { type: "text", value: "run " },
        { type: "code", value: "npm i" },
        { type: "text", value: " then" },
        { type: "codeblock", lang: "ts", value: "const u = 'https://x.y';" },
        { type: "text", value: "done" },
      ],
    );
  });

  it("never treats javascript: or other schemes as links", () => {
    expect(tokenizeMessage("javascript:alert(1)")).toEqual([
      { type: "text", value: "javascript:alert(1)" },
    ]);
  });
});

describe("isEmojiOnly", () => {
  it("detects short emoji-only messages", () => {
    expect(isEmojiOnly("👍")).toBe(true);
    expect(isEmojiOnly("❤️ 🔥")).toBe(true);
    expect(isEmojiOnly("👨‍👩‍👧")).toBe(true);
  });

  it("rejects text, digits and long runs", () => {
    expect(isEmojiOnly("ok 👍")).toBe(false);
    expect(isEmojiOnly("123")).toBe(false);
    expect(isEmojiOnly("👍👍👍👍")).toBe(false);
  });
});

describe("plainText", () => {
  it("drops code fences with their language", () => {
    expect(plainText("Here it is:\n```ts\nconst a = 1;\n```\nDone")).toBe(
      "Here it is: const a = 1; Done",
    );
  });

  it("keeps a code block's own backticks", () => {
    expect(plainText("```ts\nreturn `${n} B`;\n```")).toBe("return `${n} B`;");
  });

  it("drops a fence left open by a cut-off preview", () => {
    expect(plainText("Here it is: ```ts export function size(")).toBe(
      "Here it is: export function size(",
    );
  });

  it("keeps the text of inline code and links", () => {
    expect(plainText("Run `pnpm test` first")).toBe("Run pnpm test first");
    expect(plainText("see https://example.com/a, ok")).toBe("see https://example.com/a, ok");
  });

  it("leaves plain text as it is, on one line", () => {
    expect(plainText("  On my way\n\nsee you  ")).toBe("On my way see you");
    expect(plainText("")).toBe("");
  });

  it("stays fast on a long run of backticks", () => {
    const text = "`".repeat(200_000);
    const start = performance.now();
    plainText(text);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

/** The token values with each match in brackets, to read a result at a glance. */
function marked(text: string, query: string): string[] {
  return markMatches(tokenizeMessage(text), query).map((token) =>
    token.segments.map((segment) => (segment.match ? `[${segment.text}]` : segment.text)).join(""),
  );
}

describe("markMatches", () => {
  it("marks every match, ignoring case", () => {
    expect(marked("Helper, help me help you", "HELP")).toEqual(["[Help]er, [help] me [help] you"]);
  });

  it("marks inside links and inline code", () => {
    expect(marked("see https://example.com/help and `help()`", "help")).toEqual([
      "see ",
      "https://example.com/[help]",
      " and ",
      "[help]()",
    ]);
  });

  it("marks a match that runs across text, inline code and a link", () => {
    expect(marked("Run `pnpm test` first", "run pnpm")).toEqual([
      "[Run ]",
      "[pnpm] test",
      " first",
    ]);
    expect(marked("go to www.example.org now", "to www.ex")).toEqual([
      "go [to ]",
      "[www.ex]ample.org",
      " now",
    ]);
  });

  it("marks inside a code block, but never across its edge", () => {
    expect(marked("the size\n```ts\nsize(1)\n```", "size")).toEqual(["the [size]", "[size](1)"]);
    expect(marked("tail\n```\nhead\n```", "tail head")).toEqual(["tail", "head"]);
  });

  it("keeps the original text when lower-casing changes a character's length", () => {
    // "İ" lower-cases to two code units; the marks still cut the original text.
    expect(marked("İstanbul is big", "is")).toEqual(["İstanbul [is] big"]);
    expect(marked("X\u0130Y", "i\u0307")).toEqual(["X[\u0130]Y"]);
  });

  it("marks nothing for an empty query", () => {
    expect(marked("hello", "")).toEqual(["hello"]);
    expect(markMatches(tokenizeMessage("hello"), "")[0].segments).toEqual([
      { text: "hello", match: false },
    ]);
  });

  it("returns text segments only, never markup", () => {
    const [token] = markMatches(tokenizeMessage("<b>bold</b> text"), "bold");
    expect(token.segments).toEqual([
      { text: "<b>", match: false },
      { text: "bold", match: true },
      { text: "</b> text", match: false },
    ]);
  });

  it("stays fast with many matches in many tokens", () => {
    const text = "`a` a ".repeat(20_000);
    const start = performance.now();
    const tokens = markMatches(tokenizeMessage(text), "a");
    expect(performance.now() - start).toBeLessThan(1000);
    expect(tokens).toHaveLength(40_000);
    expect(tokens.every((token) => token.segments.some((segment) => segment.match))).toBe(true);
  });
});

describe("textMatches", () => {
  it("finds what a reader sees, across tokens and ignoring case", () => {
    expect(textMatches("Run `pnpm test` first", "RUN PNPM")).toBe(true);
    expect(textMatches("Run `pnpm test` first", "walk")).toBe(false);
    expect(textMatches("anything", "")).toBe(false);
  });
});
