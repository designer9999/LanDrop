import { describe, expect, it } from "vitest";
import { plainText } from "./plain-text";

describe("plainText", () => {
  it("drops code fences with their language", () => {
    expect(plainText("Here it is:\n```ts\nconst a = 1;\n```\nDone")).toBe(
      "Here it is: const a = 1; Done",
    );
  });

  it("drops a fence left open by a cut-off preview", () => {
    expect(plainText("Here it is: ```ts export function size(")).toBe(
      "Here it is: export function size(",
    );
  });

  it("keeps the text of inline code", () => {
    expect(plainText("Run `pnpm test` first")).toBe("Run pnpm test first");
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
