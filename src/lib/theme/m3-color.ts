/**
 * Dynamic colour: every Material colour role from one seed colour, a scheme
 * variant and light or dark, through the HCT algorithms of
 * @material/material-color-utilities.
 */
import {
  argbFromHex,
  Blend,
  hexFromArgb,
  Hct,
  SchemeContent,
  SchemeExpressive,
  SchemeFidelity,
  SchemeFruitSalad,
  SchemeMonochrome,
  SchemeNeutral,
  SchemeRainbow,
  SchemeTonalSpot,
  SchemeVibrant,
  TonalPalette,
  type DynamicScheme,
} from "@material/material-color-utilities";
import { avatarColor, successColor } from "../design/tokens";
import {
  AVATAR_COLOR_ROLES,
  M3_COLOR_ROLES,
  type AppColorTokens,
  type M3ColorTokens,
  type ThemeColorTokens,
} from "./color-roles";

export type { AppColorTokens, M3ColorTokens, ThemeColorTokens } from "./color-roles";

export type SchemeVariant =
  | "tonalSpot"
  | "vibrant"
  | "expressive"
  | "fidelity"
  | "content"
  | "monochrome"
  | "neutral"
  | "rainbow"
  | "fruitSalad";

/**
 * The colour specification the schemes are built to. "2025" is the Material 3
 * Expressive specification. The library applies it to the tonal spot,
 * vibrant, expressive and neutral variants and builds the other five to
 * "2021", which is the only specification they have.
 */
export const COLOR_SPEC_VERSION = "2025";

type SchemeConstructor = new (
  hct: Hct,
  isDark: boolean,
  contrast: number,
  specVersion?: "2021" | "2025",
) => DynamicScheme;

const SCHEME_CONSTRUCTORS: Record<SchemeVariant, SchemeConstructor> = {
  tonalSpot: SchemeTonalSpot,
  vibrant: SchemeVibrant,
  expressive: SchemeExpressive,
  fidelity: SchemeFidelity,
  content: SchemeContent,
  monochrome: SchemeMonochrome,
  neutral: SchemeNeutral,
  rainbow: SchemeRainbow,
  fruitSalad: SchemeFruitSalad,
};

export const VARIANT_INFO: {
  id: SchemeVariant;
  name: string;
  desc: string;
}[] = [
  { id: "tonalSpot", name: "Tonal Spot", desc: "Balanced, safe default" },
  { id: "vibrant", name: "Vibrant", desc: "Bold and saturated" },
  { id: "expressive", name: "Expressive", desc: "Creative hue shifts" },
  { id: "fidelity", name: "Fidelity", desc: "Preserves seed color" },
  { id: "content", name: "Content", desc: "Seed in containers" },
  { id: "neutral", name: "Neutral", desc: "Whisper of color" },
  { id: "monochrome", name: "Monochrome", desc: "Pure grayscale" },
  { id: "rainbow", name: "Rainbow", desc: "Colorful surfaces" },
  { id: "fruitSalad", name: "Fruit Salad", desc: "Playful shifted hues" },
];

/**
 * The seed colours offered as swatches, each with the name a screen reader
 * announces and the swatch's tooltip shows.
 */
export const PRESETS = [
  { name: "Purple", color: "#6750A4" },
  { name: "Ruby", color: "#B91C1C" },
  { name: "Teal", color: "#0D9488" },
  { name: "Blue", color: "#2563EB" },
  { name: "Amber", color: "#D97706" },
  { name: "Violet", color: "#7C3AED" },
  { name: "Emerald", color: "#059669" },
  { name: "Red", color: "#DC2626" },
  { name: "Indigo", color: "#4F46E5" },
  { name: "Orange", color: "#EA580C" },
  { name: "Cyan", color: "#0891B2" },
  { name: "Fuchsia", color: "#C026D3" },
  { name: "Lime", color: "#65A30D" },
  { name: "Rose", color: "#E11D48" },
  { name: "Sky blue", color: "#0284C7" },
  { name: "Yellow", color: "#FACC15" },
] as const satisfies readonly { name: string; color: string }[];

export const PRESET_COLORS: readonly string[] = PRESETS.map((preset) => preset.color);

/**
 * The theme a first launch starts with. Tonal Spot is Material's default
 * dynamic-colour style: secondary and tertiary stay close to the seed's hue,
 * so selection and tonal controls read as part of one palette. Expressive
 * shifts them far from the seed (green inside a purple app).
 */
export const DEFAULT_THEME = {
  seedColor: "#6750A4",
  variant: "tonalSpot",
  isDark: true,
} as const satisfies { seedColor: string; variant: SchemeVariant; isDark: boolean };

type SuccessTokens = Pick<
  AppColorTokens,
  "success" | "onSuccess" | "successContainer" | "onSuccessContainer"
>;
type AvatarTokens = Omit<AppColorTokens, keyof SuccessTokens>;

/** How many colours a device's avatar can have. */
export const AVATAR_COLOR_COUNT = AVATAR_COLOR_ROLES.length;

/**
 * The avatar colours: each identity hue moved a little toward the scheme's
 * source colour, at one tone in both schemes, with the palette's lightest
 * tone for the initial or icon on it.
 */
function avatarTokens(sourceColorArgb: number): AvatarTokens {
  const { sources, tones } = avatarColor;
  const palettes = sources.map((hex) =>
    TonalPalette.fromInt(Blend.harmonize(argbFromHex(hex), sourceColorArgb)),
  );
  const colors = Object.fromEntries(
    AVATAR_COLOR_ROLES.map((role, index) => [
      role,
      hexFromArgb(palettes[index].tone(tones.avatar)),
    ]),
  ) as Omit<AvatarTokens, "onAvatar">;
  return { ...colors, onAvatar: hexFromArgb(palettes[0].tone(tones.onAvatar)) };
}

function successTokens(sourceColorArgb: number, isDark: boolean): SuccessTokens {
  // Harmonizing moves the green's hue a little toward the scheme's source
  // colour, so it sits with the scheme without reading as another colour.
  const harmonized = Blend.harmonize(argbFromHex(successColor.source), sourceColorArgb);
  const palette = TonalPalette.fromInt(harmonized);
  const tones = successColor.tones[isDark ? "dark" : "light"];
  return {
    success: hexFromArgb(palette.tone(tones.success)),
    onSuccess: hexFromArgb(palette.tone(tones.onSuccess)),
    successContainer: hexFromArgb(palette.tone(tones.successContainer)),
    onSuccessContainer: hexFromArgb(palette.tone(tones.onSuccessContainer)),
  };
}

function schemeOf(
  seedArgb: number,
  variant: SchemeVariant,
  isDark: boolean,
  contrastLevel = 0,
): DynamicScheme {
  const SchemeClass = SCHEME_CONSTRUCTORS[variant];
  return new SchemeClass(Hct.fromInt(seedArgb), isDark, contrastLevel, COLOR_SPEC_VERSION);
}

/** Generate every colour role from a seed colour. */
export function generateColorTokens(
  seedHex: string,
  variant: SchemeVariant = DEFAULT_THEME.variant,
  isDark: boolean = DEFAULT_THEME.isDark,
  contrastLevel: number = 0.0,
): ThemeColorTokens {
  const seedArgb = argbFromHex(seedHex);
  const scheme = schemeOf(seedArgb, variant, isDark, contrastLevel);
  const roles = Object.fromEntries(
    M3_COLOR_ROLES.map((role) => [role, hexFromArgb(scheme[role])]),
  ) as M3ColorTokens;
  return { ...roles, ...successTokens(seedArgb, isDark), ...avatarTokens(seedArgb) };
}

/**
 * The primary, secondary and tertiary colour of a scheme, for its preview.
 * Each role is computed when it is read, so this costs a fraction of the
 * whole palette, and the Appearance page previews nine schemes at once.
 */
export function accentColors(
  seedHex: string,
  variant: SchemeVariant,
  isDark: boolean,
): [string, string, string] {
  const scheme = schemeOf(argbFromHex(seedHex), variant, isDark);
  return [hexFromArgb(scheme.primary), hexFromArgb(scheme.secondary), hexFromArgb(scheme.tertiary)];
}
