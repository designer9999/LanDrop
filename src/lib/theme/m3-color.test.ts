import { registerHooks } from "node:module";
import { describe, expect, it } from "vitest";
import { appValues, defaultSchemeColors } from "../design/tokens";
import { THEME_COLOR_ROLES, type ThemeColorRole, type ThemeColorTokens } from "./color-roles";

// @material/material-color-utilities 0.4.0 imports some of its own files
// without an extension. Vite's bundler accepts that; Node's loader, which
// Vitest uses for dependencies, does not. Finish those specifiers here.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".") || /\.[cm]?js$/.test(specifier)) throw error;
      return nextResolve(`${specifier}.js`, context);
    }
  },
});
const { DEFAULT_THEME, PRESETS, PRESET_COLORS, VARIANT_INFO, accentColors, generateColorTokens } =
  await import("./m3-color");

/** WCAG 2 relative luminance of a `#rrggbb` colour. */
function luminance(hex: string): number {
  const channel = (offset: number) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** Content on its container: text needs 4.5:1. */
const TEXT_PAIRS: [ThemeColorRole, ThemeColorRole][] = [
  ["onPrimary", "primary"],
  ["onPrimaryContainer", "primaryContainer"],
  ["onSecondary", "secondary"],
  ["onSecondaryContainer", "secondaryContainer"],
  ["onTertiary", "tertiary"],
  ["onTertiaryContainer", "tertiaryContainer"],
  ["onError", "error"],
  ["onErrorContainer", "errorContainer"],
  ["onSurface", "surface"],
  ["onSurface", "surfaceContainerHighest"],
  ["onSurfaceVariant", "surface"],
  ["onSurfaceVariant", "surfaceContainerHighest"],
  ["inverseOnSurface", "inverseSurface"],
  ["onPrimaryFixed", "primaryFixed"],
  ["onPrimaryFixedVariant", "primaryFixedDim"],
  ["onSecondaryFixed", "secondaryFixed"],
  ["onTertiaryFixed", "tertiaryFixed"],
  ["onSuccess", "success"],
  ["onSuccessContainer", "successContainer"],
];

/** Coloured content and boundaries on a surface: 3:1. */
const GRAPHIC_PAIRS: [ThemeColorRole, ThemeColorRole][] = [
  ["primary", "surface"],
  ["primary", "surfaceContainerHighest"],
  ["error", "surface"],
  ["outline", "surface"],
  ["inversePrimary", "inverseSurface"],
  ["success", "surface"],
];

function everyScheme(): { label: string; tokens: ThemeColorTokens }[] {
  const schemes: { label: string; tokens: ThemeColorTokens }[] = [];
  for (const { id } of VARIANT_INFO) {
    for (const seed of PRESET_COLORS) {
      for (const isDark of [false, true]) {
        schemes.push({
          label: `${id} ${seed} ${isDark ? "dark" : "light"}`,
          tokens: generateColorTokens(seed, id, isDark),
        });
      }
    }
  }
  return schemes;
}

function formatTable(tokens: ThemeColorTokens): string {
  return THEME_COLOR_ROLES.map((role) => `    ${role}: "${tokens[role]}",`).join("\n");
}

describe("generateColorTokens", () => {
  it("gives every role a colour, for every variant, preset and scheme", () => {
    for (const { label, tokens } of everyScheme()) {
      expect(Object.keys(tokens), label).toEqual([...THEME_COLOR_ROLES]);
      for (const role of THEME_COLOR_ROLES) {
        expect(tokens[role], `${label} ${role}`).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
  });

  it("keeps text and boundaries readable in every scheme", () => {
    const failures: string[] = [];
    for (const { label, tokens } of everyScheme()) {
      for (const [pairs, minimum] of [
        [TEXT_PAIRS, 4.5],
        [GRAPHIC_PAIRS, 3],
      ] as const) {
        for (const [content, container] of pairs) {
          const ratio = contrast(tokens[content], tokens[container]);
          // The library targets these ratios in tone space; allow its rounding.
          if (ratio < minimum - 0.1) {
            failures.push(`${label}: ${content} on ${container} is ${ratio.toFixed(2)}:1`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it("keeps media timestamps readable over black and white pixels", () => {
    const opacity = appValues["media-veil-opacity"];
    for (const { label, tokens } of everyScheme()) {
      for (const pixel of [0, 255]) {
        const background = tokens.inverseSurface.replace(/[0-9a-f]{2}/gi, (channel) => {
          const mixed = parseInt(channel, 16) * opacity + pixel * (1 - opacity);
          return Math.round(mixed).toString(16).padStart(2, "0");
        });
        expect(contrast(tokens.inverseOnSurface, background), label).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("matches the static colours the stylesheet starts with", () => {
    const generated = {
      dark: generateColorTokens(DEFAULT_THEME.seedColor, DEFAULT_THEME.variant, true),
      light: generateColorTokens(DEFAULT_THEME.seedColor, DEFAULT_THEME.variant, false),
    };
    const replacement = `  dark: {\n${formatTable(generated.dark)}\n  },\n  light: {\n${formatTable(generated.light)}\n  },`;
    expect(
      defaultSchemeColors,
      `defaultSchemeColors in src/lib/design/tokens.ts is stale. Replace its body with:\n${replacement}\nthen run node src/lib/design/write-tokens.ts`,
    ).toEqual(generated);
  });

  it("builds the expressive variant to the 2025 specification, which keeps the seed's hue", () => {
    // Under the 2021 specification this variant turned a purple seed teal.
    const { primary } = generateColorTokens("#6750A4", "expressive", false);
    expect(primary).toBe("#6850a5");
  });

  it("derives the success colours from the seed, so they move with the scheme", () => {
    const purple = generateColorTokens("#6750A4", "tonalSpot", false);
    const orange = generateColorTokens("#D97706", "tonalSpot", false);
    expect(purple.success).not.toBe(orange.success);
  });
});

describe("accentColors", () => {
  it("previews every variant in the colours the whole palette would have", () => {
    for (const { id } of VARIANT_INFO) {
      for (const isDark of [true, false]) {
        const { primary, secondary, tertiary } = generateColorTokens("#0D9488", id, isDark);
        expect(accentColors("#0D9488", id, isDark), id).toEqual([primary, secondary, tertiary]);
      }
    }
  });
});

describe("PRESETS", () => {
  it("gives every swatch a human name to announce, not its hex code", () => {
    const names = PRESETS.map((preset) => preset.name);
    expect(new Set(names).size).toBe(PRESETS.length);
    for (const name of names) expect(name).toMatch(/^[A-Z][a-z]+(?: [a-z]+)?$/);
    expect(PRESET_COLORS).toEqual(PRESETS.map((preset) => preset.color));
    expect(PRESET_COLORS).toContain(DEFAULT_THEME.seedColor);
  });
});
