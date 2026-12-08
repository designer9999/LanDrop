import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyThemeToDOM } from "./apply-theme";
import type { M3ColorTokens } from "./m3-color";

const style = { colorScheme: "", setProperty: vi.fn() };
const stored = new Map<string, string>();
const dark = { surface: "#141218", onSurface: "#e6e0e9" } as unknown as M3ColorTokens;
const light = { surface: "#fef7ff", onSurface: "#1d1b20" } as unknown as M3ColorTokens;

beforeEach(() => {
  style.colorScheme = "";
  style.setProperty.mockReset();
  stored.clear();
  vi.stubGlobal("document", { documentElement: { style } });
  vi.stubGlobal("localStorage", {
    setItem: (key: string, value: string) => stored.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("applyThemeToDOM", () => {
  it("switches native controls and scrollbars together with the palette", () => {
    applyThemeToDOM(dark, true);
    expect(style.colorScheme).toBe("dark");
    applyThemeToDOM(light, false);
    expect(style.colorScheme).toBe("light");
  });

  it("writes the colour roles and caches the surface pair for the boot script", () => {
    applyThemeToDOM(light, false);
    expect(style.setProperty).toHaveBeenCalledWith("--md-sys-color-surface", "#fef7ff");
    expect(style.setProperty).toHaveBeenCalledWith("--md-sys-color-on-surface", "#1d1b20");
    expect(JSON.parse(stored.get("landrop-theme-boot") ?? "{}")).toEqual({
      surface: "#fef7ff",
      onSurface: "#1d1b20",
    });
  });
});
