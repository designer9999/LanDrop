import type { M3ColorTokens } from "./m3-color";
import { tokensToCssVars } from "./m3-tokens";

export function applyThemeToDOM(tokens: M3ColorTokens, isDark: boolean): void {
  const vars = tokensToCssVars(tokens);
  const root = document.documentElement;
  for (const [prop, value] of Object.entries(vars)) {
    root.style.setProperty(prop, value);
  }
  // Native controls and scrollbars follow color-scheme, not the palette. The
  // boot script sets it once before first paint; keep it right after a toggle.
  root.style.colorScheme = isDark ? "dark" : "light";
  // Cache the surface pair for the pre-paint boot script (public/boot-theme.js)
  // so the next launch's first frame matches this theme.
  try {
    localStorage.setItem(
      "landrop-theme-boot",
      JSON.stringify({ surface: tokens.surface, onSurface: tokens.onSurface }),
    );
  } catch {
    /* non-fatal */
  }
}
