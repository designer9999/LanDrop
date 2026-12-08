import { describe, expect, it } from "vitest";
import { parseShortcut } from "./shortcut";

const accepted = (input: string) => {
  const result = parseShortcut(input);
  return result.ok ? result.shortcut : `rejected: ${result.reason}`;
};

describe("parseShortcut", () => {
  it("accepts a function key on its own", () => {
    expect(accepted("F3")).toBe("F3");
    expect(accepted("f24")).toBe("F24");
    expect(accepted("Pause")).toBe("PAUSE");
  });

  it("normalises case and spacing into the stored form", () => {
    expect(accepted(" ctrl + shift + l ")).toBe("CTRL+SHIFT+L");
    expect(accepted("CmdOrCtrl+Alt+Space")).toBe("CMDORCTRL+ALT+SPACE");
    expect(accepted("alt+f9")).toBe("ALT+F9");
    expect(accepted("Ctrl+;")).toBe("CTRL+;");
    expect(accepted("Super+Numpad5")).toBe("SUPER+NUMPAD5");
  });

  it("rejects an empty or unfinished shortcut", () => {
    expect(parseShortcut("").ok).toBe(false);
    expect(parseShortcut("   ").ok).toBe(false);
    expect(parseShortcut("CTRL+").ok).toBe(false);
    expect(parseShortcut("CTRL++L").ok).toBe(false);
    expect(parseShortcut("CTRL+SHIFT").ok).toBe(false);
  });

  it("rejects keys the system cannot register", () => {
    expect(parseShortcut("CTRL+WOMBAT").ok).toBe(false);
    expect(parseShortcut("F25").ok).toBe(false);
    expect(parseShortcut("CTRL+AB").ok).toBe(false);
  });

  it("rejects more than one key, or a modifier after the key", () => {
    expect(parseShortcut("CTRL+C+A").ok).toBe(false);
    expect(parseShortcut("CTRL+C+SHIFT").ok).toBe(false);
  });

  it("rejects a typing key that would be taken away from every other app", () => {
    // Each of these is also what a half-typed "CTRL+SHIFT+L" looks like.
    for (const input of ["C", "5", "SPACE", "ENTER", "SHIFT+A", "DELETE", "UP"]) {
      const result = parseShortcut(input);
      expect(result.ok, input).toBe(false);
      if (!result.ok) expect(result.reason).toMatch(/Ctrl, Alt/);
    }
  });
});
