import { describe, expect, it } from "vitest";
import { clipText, wellFormed } from "./text";

const HALF_HIGH = "😀".slice(0, 1);
const HALF_LOW = "😀".slice(1);

describe("clipText", () => {
  it("keeps text within the limit as it is", () => {
    expect(clipText("hello", 5)).toBe("hello");
    expect(clipText("", 3)).toBe("");
    expect(clipText("a😀", 3)).toBe("a😀");
  });

  it("cuts before a character the limit would split", () => {
    expect(clipText("ab😀", 3)).toBe("ab");
    expect(clipText("ab😀c", 4)).toBe("ab😀");
    expect(clipText("😀", 1)).toBe("");
    expect(clipText(`${"a".repeat(199)}😀`, 200).isWellFormed()).toBe(true);
  });
});

describe("wellFormed", () => {
  it("replaces each half character and keeps whole ones", () => {
    expect(wellFormed("plain 😀 text")).toBe("plain 😀 text");
    expect(wellFormed(`a${HALF_HIGH}`)).toBe("a�");
    expect(wellFormed(`${HALF_LOW}b`)).toBe("�b");
    expect(wellFormed(`${HALF_LOW}${HALF_HIGH}`)).toBe("��");
    expect(wellFormed(`${HALF_HIGH}😀`)).toBe("�😀");
  });
});
