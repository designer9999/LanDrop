/**
 * The one place theme state is written to the document: colour roles,
 * `color-scheme`, the `data-theme` attribute the static fallbacks select on,
 * and window transparency.
 */
import type { ThemeColorTokens } from "./color-roles";
import { tokensToCssVars } from "./m3-tokens";

/** localStorage key of the colour roles `public/boot-theme.js` paints before the bundle loads. */
export const THEME_BOOT_KEY = "landrop-theme-boot";
/** localStorage key that tells the boot script the page was last left transparent. */
export const THEME_TRANSPARENT_KEY = "landrop-theme-transparent";

export function applyThemeToDOM(tokens: Partial<ThemeColorTokens>, isDark: boolean): void {
  const vars = tokensToCssVars(tokens);
  const root = document.documentElement;
  for (const [prop, value] of Object.entries(vars)) {
    root.style.setProperty(prop, value);
  }
  // Native controls and scrollbars follow color-scheme, not the palette. The
  // boot script sets it once before first paint; keep it right after a toggle.
  root.style.colorScheme = isDark ? "dark" : "light";
  root.setAttribute("data-theme", isDark ? "dark" : "light");
  // Cache the roles for the pre-paint boot script, so the next launch's first
  // frame already has this theme.
  try {
    localStorage.setItem(THEME_BOOT_KEY, JSON.stringify({ vars }));
  } catch {
    /* non-fatal */
  }
}

/**
 * The inline style that puts an element and everything in it in a scheme of
 * its own, whatever the page around it shows: every colour role as a custom
 * property, and the `color-scheme` native controls follow.
 */
export function schemeStyle(tokens: Partial<ThemeColorTokens>, isDark: boolean): string {
  const declarations = Object.entries(tokensToCssVars(tokens)).map(
    ([property, value]) => `${property}:${value}`,
  );
  return [...declarations, `color-scheme:${isDark ? "dark" : "light"}`].join(";");
}

/**
 * How opaque the app's backdrop is over a translucent window, from the
 * setting's 0–100: never fully clear, so text stays readable, and never
 * fully opaque, so the effect stays visible.
 */
export function backdropOpacity(percent: number): number {
  const clamped = Math.max(0, Math.min(100, percent));
  return 0.05 + (clamped * 0.75) / 100;
}

/**
 * Make the page transparent (or opaque again) for a translucent window
 * backdrop. The window effect itself is the platform layer's job; this
 * writes only what the stylesheets select on.
 */
export function applyTransparencyToDOM(enabled: boolean, opacityPercent = 100): void {
  const root = document.documentElement;
  root.style.background = enabled ? "transparent" : "";
  root.toggleAttribute("data-transparent", enabled);
  if (enabled) {
    root.style.setProperty("--app-backdrop-opacity", String(backdropOpacity(opacityPercent)));
  } else {
    root.style.removeProperty("--app-backdrop-opacity");
  }
  // Remembered for the boot script, so the next launch starts transparent.
  try {
    if (enabled) localStorage.setItem(THEME_TRANSPARENT_KEY, "1");
    else localStorage.removeItem(THEME_TRANSPARENT_KEY);
  } catch {
    /* non-fatal */
  }
}
