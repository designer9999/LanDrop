import { describe, expect, it } from "vitest";
import { isEmojiOnly, tokenizeMessage } from "./rich-text";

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
