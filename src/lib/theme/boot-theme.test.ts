import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { defaultSchemeColors } from "../design/tokens";
import { THEME_BOOT_KEY, THEME_TRANSPARENT_KEY } from "./apply-theme";

const script = readFileSync(new URL("../../../public/boot-theme.js", import.meta.url), "utf8");

interface FakeRoot {
  attributes: Map<string, string>;
  properties: Map<string, string>;
  style: {
    colorScheme: string;
    background: string;
    setProperty(name: string, value: string): void;
  };
  setAttribute(name: string, value: string): void;
}

/** Run the boot script against a fake document and the given stored values. */
function boot(storage: Record<string, string>): FakeRoot {
  const root: FakeRoot = {
    attributes: new Map(),
    properties: new Map(),
    style: {
      colorScheme: "",
      background: "",
      setProperty: (name, value) => root.properties.set(name, value),
    },
    setAttribute: (name, value) => root.attributes.set(name, value),
  };
  const run = new Function("document", "localStorage", script);
  run({ documentElement: root }, { getItem: (key: string) => storage[key] ?? null });
  return root;
}

describe("boot-theme.js", () => {
  it("carries the default theme's surface colours", () => {
    expect(script).toContain(`dark: "${defaultSchemeColors.dark.surface}"`);
    expect(script).toContain(`light: "${defaultSchemeColors.light.surface}"`);
  });

  it("starts dark on a first run, leaving the colours to the stylesheet", () => {
    const root = boot({});
    expect(root.attributes.get("data-theme")).toBe("dark");
    expect(root.style.colorScheme).toBe("dark");
    expect(root.properties.size).toBe(0);
  });

  it("selects the light scheme and lays the cached roles over the defaults", () => {
    const vars = { "--md-sys-color-surface": "#fef7ff", "--md-sys-color-primary": "#6750a4" };
    const root = boot({
      "landrop-theme": JSON.stringify({ isDark: false }),
      [THEME_BOOT_KEY]: JSON.stringify({ vars }),
    });
    expect(root.attributes.get("data-theme")).toBe("light");
    expect(root.style.colorScheme).toBe("light");
    expect(Object.fromEntries(root.properties)).toEqual(vars);
    expect(root.style.background).toContain("--md-sys-color-surface");
  });

  it("reads the cache an earlier version wrote", () => {
    const root = boot({
      [THEME_BOOT_KEY]: JSON.stringify({ surface: "#141218", onSurface: "#e6e0e9" }),
    });
    expect(root.properties.get("--md-sys-color-surface")).toBe("#141218");
    expect(root.properties.get("--md-sys-color-on-surface")).toBe("#e6e0e9");
  });

  it("keeps the page transparent from the first frame when the window is translucent", () => {
    const root = boot({
      "landrop-theme": JSON.stringify({ isDark: true, mica: true }),
      [THEME_TRANSPARENT_KEY]: "1",
    });
    expect(root.style.background).toBe("transparent");
    expect(root.attributes.has("data-transparent")).toBe(true);
  });

  it("sets no attribute that only applyTransparencyToDOM could take away again", () => {
    // Transparency switched by code that does not use applyTransparencyToDOM
    // leaves no record; the attribute would then outlive the setting.
    const root = boot({ "landrop-theme": JSON.stringify({ isDark: true, mica: true }) });
    expect(root.style.background).toBe("transparent");
    expect(root.attributes.has("data-transparent")).toBe(false);
  });

  it("is never transparent in the light scheme", () => {
    const root = boot({
      "landrop-theme": JSON.stringify({ isDark: false, mica: true }),
      [THEME_TRANSPARENT_KEY]: "1",
    });
    expect(root.style.background).not.toBe("transparent");
    expect(root.attributes.has("data-transparent")).toBe(false);
  });

  it("ignores anything in the cache that is not a custom property", () => {
    const root = boot({
      [THEME_BOOT_KEY]: JSON.stringify({ vars: { background: "red", "--md-sys-color-scrim": 7 } }),
    });
    expect(root.properties.size).toBe(0);
  });

  it("survives a corrupt cache", () => {
    expect(() => boot({ "landrop-theme": "{not json" })).not.toThrow();
  });
});
