/**
 * The names of the colour roles and of the custom properties that carry
 * them. No dependencies, so the token generator can import it.
 */

/**
 * Material's colour roles (md.sys.color.*), in the order the documentation
 * lists them: Styles/Color/Roles.txt and the token set "Color schemes" in
 * Styles/Color/Static.txt.
 */
export const M3_COLOR_ROLES = [
  "primary",
  "onPrimary",
  "primaryContainer",
  "onPrimaryContainer",
  "secondary",
  "onSecondary",
  "secondaryContainer",
  "onSecondaryContainer",
  "tertiary",
  "onTertiary",
  "tertiaryContainer",
  "onTertiaryContainer",
  "error",
  "onError",
  "errorContainer",
  "onErrorContainer",
  "primaryFixed",
  "primaryFixedDim",
  "onPrimaryFixed",
  "onPrimaryFixedVariant",
  "secondaryFixed",
  "secondaryFixedDim",
  "onSecondaryFixed",
  "onSecondaryFixedVariant",
  "tertiaryFixed",
  "tertiaryFixedDim",
  "onTertiaryFixed",
  "onTertiaryFixedVariant",
  "surface",
  "onSurface",
  "surfaceVariant",
  "onSurfaceVariant",
  "surfaceDim",
  "surfaceBright",
  "surfaceContainerLowest",
  "surfaceContainerLow",
  "surfaceContainer",
  "surfaceContainerHigh",
  "surfaceContainerHighest",
  "background",
  "onBackground",
  "outline",
  "outlineVariant",
  "inverseSurface",
  "inverseOnSurface",
  "inversePrimary",
  "surfaceTint",
  "shadow",
  "scrim",
] as const;
export type M3ColorRole = (typeof M3_COLOR_ROLES)[number];
export type M3ColorTokens = Record<M3ColorRole, string>;

/**
 * The app's static colour group: a "success" green, harmonized with the
 * scheme. Material does not define it, so its properties are `--app-color-*`.
 */
export const APP_COLOR_ROLES = [
  "success",
  "onSuccess",
  "successContainer",
  "onSuccessContainer",
] as const;
export type AppColorRole = (typeof APP_COLOR_ROLES)[number];
export type AppColorTokens = Record<AppColorRole, string>;

/** Everything the theme writes: Material's roles and the app's. */
export type ThemeColorTokens = M3ColorTokens & AppColorTokens;
export type ThemeColorRole = M3ColorRole | AppColorRole;

export const THEME_COLOR_ROLES: readonly ThemeColorRole[] = [...M3_COLOR_ROLES, ...APP_COLOR_ROLES];

/** `onSurfaceVariant` → `on-surface-variant`. */
export function toKebab(key: string): string {
  return key.replace(/([A-Z])/g, "-$1").toLowerCase();
}

const APP_ROLES: ReadonlySet<string> = new Set(APP_COLOR_ROLES);

/** `primaryContainer` → `--md-sys-color-primary-container`; `success` → `--app-color-success`. */
export function colorCustomProperty(role: string): string {
  return `${APP_ROLES.has(role) ? "--app-color-" : "--md-sys-color-"}${toKebab(role)}`;
}
