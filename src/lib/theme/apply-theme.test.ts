import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyThemeToDOM,
  applyTransparencyToDOM,
  backdropOpacity,
  schemeStyle,
  THEME_BOOT_KEY,
  THEME_TRANSPARENT_KEY,
} from "./apply-theme";
import type { ThemeColorTokens } from "./color-roles";

const properties = new Map<string, string>();
const attributes = new Map<string, string>();
const style = {
  colorScheme: "",
  background: "",
  setProperty: vi.fn((name: string, value: string) => properties.set(name, value)),
  removeProperty: vi.fn((name: string) => properties.delete(name)),
};
const stored = new Map<string, string>();
const dark: Partial<ThemeColorTokens> = { surface: "#141218", onSurface: "#e6e0e9" };
const light: Partial<ThemeColorTokens> = { surface: "#fef7ff", onSurface: "#1d1b20" };

beforeEach(() => {
  style.colorScheme = "";
  style.background = "";
  style.setProperty.mockClear();
  properties.clear();
  attributes.clear();
  stored.clear();
  vi.stubGlobal("document", {
    documentElement: {
      style,
      setAttribute: (name: string, value: string) => attributes.set(name, value),
      toggleAttribute: (name: string, force: boolean) =>
        force ? attributes.set(name, "") : attributes.delete(name),
    },
  });
  vi.stubGlobal("localStorage", {
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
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

  it("marks the scheme so the static fallbacks agree with it", () => {
    applyThemeToDOM(light, false);
    expect(attributes.get("data-theme")).toBe("light");
    applyThemeToDOM(dark, true);
    expect(attributes.get("data-theme")).toBe("dark");
  });

  it("writes the colour roles and caches them for the boot script", () => {
    applyThemeToDOM(light, false);
    expect(style.setProperty).toHaveBeenCalledWith("--md-sys-color-surface", "#fef7ff");
    expect(style.setProperty).toHaveBeenCalledWith("--md-sys-color-on-surface", "#1d1b20");
    expect(JSON.parse(stored.get(THEME_BOOT_KEY) ?? "{}")).toEqual({
      vars: {
        "--md-sys-color-surface": "#fef7ff",
        "--md-sys-color-on-surface": "#1d1b20",
      },
    });
  });

  it("writes the app's own roles under the app prefix", () => {
    applyThemeToDOM({ success: "#006c50" }, false);
    expect(properties.get("--app-color-success")).toBe("#006c50");
  });

  it("still themes the page when storage is unavailable", () => {
    vi.stubGlobal("localStorage", {
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(() => applyThemeToDOM(dark, true)).not.toThrow();
    expect(style.colorScheme).toBe("dark");
  });
});

describe("applyTransparencyToDOM", () => {
  it("clears the page background and marks the document while the window is translucent", () => {
    applyTransparencyToDOM(true, 70);
    expect(style.background).toBe("transparent");
    expect(attributes.has("data-transparent")).toBe(true);
    expect(Number(properties.get("--app-backdrop-opacity"))).toBeCloseTo(0.575);
    expect(stored.get(THEME_TRANSPARENT_KEY)).toBe("1");
  });

  it("puts everything back when transparency is turned off", () => {
    applyTransparencyToDOM(true, 70);
    applyTransparencyToDOM(false);
    expect(style.background).toBe("");
    expect(attributes.has("data-transparent")).toBe(false);
    expect(properties.has("--app-backdrop-opacity")).toBe(false);
    expect(stored.has(THEME_TRANSPARENT_KEY)).toBe(false);
  });

  it("still switches the page when storage is unavailable", () => {
    vi.stubGlobal("localStorage", {
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(() => applyTransparencyToDOM(true, 70)).not.toThrow();
    expect(style.background).toBe("transparent");
  });
});

describe("schemeStyle", () => {
  it("writes every role as a custom property, with the scheme native controls follow", () => {
    expect(schemeStyle({ surface: "#141218", success: "#61dcb0" }, true)).toBe(
      "--md-sys-color-surface:#141218;--app-color-success:#61dcb0;color-scheme:dark",
    );
    expect(schemeStyle({}, false)).toBe("color-scheme:light");
  });
});

describe("backdropOpacity", () => {
  it("never goes fully clear or fully opaque, whatever the setting holds", () => {
    expect(backdropOpacity(0)).toBeCloseTo(0.05);
    expect(backdropOpacity(100)).toBeCloseTo(0.8);
    expect(backdropOpacity(-20)).toBeCloseTo(0.05);
    expect(backdropOpacity(400)).toBeCloseTo(0.8);
  });
});
