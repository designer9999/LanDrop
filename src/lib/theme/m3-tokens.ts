import { colorCustomProperty, toKebab, type ThemeColorTokens } from "./color-roles";

export { toKebab };

/**
 * Colour roles as custom properties: Material's as `--md-sys-color-*`, the
 * app's own (success) as `--app-color-*`.
 */
export function tokensToCssVars(tokens: Partial<ThemeColorTokens>): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [key, value] of Object.entries(tokens)) {
    vars[colorCustomProperty(key)] = value;
  }
  return vars;
}
