/**
 * LanDrop design tokens: the one place a timing, easing, shape, type, spacing,
 * state or layer value is written down.
 *
 * Part 1 holds Material 3 values verbatim. Each table names the page of the
 * offline documentation copy it was read from (m3.material.io, captured
 * 2026-11-03, kept outside the repository). `tokens.docs.test.ts` re-reads
 * those pages when the copy is present and fails on any difference.
 *
 * Part 2 holds values the documentation states without giving them a token
 * name (measurement tables and prose). Part 3 holds app-level tokens that
 * Material does not define at all.
 *
 * `tokens.css` is generated from this file by `render-tokens.ts`; run
 * `node src/lib/design/write-tokens.ts` after changing anything here.
 * Custom property prefixes:
 *   --md-sys-*, --md-ref-*, --md-comp-*  a token named in the documentation
 *   --md-spec-*                          a documented value without a token name
 *   --app-*                              an app-level token
 */

export type CubicBezier = readonly [number, number, number, number];

/** A length in dp. One dp is one CSS px. */
export interface Dp {
  readonly dp: number;
}
/** A reference to another token, written with the documentation's dotted name. */
export interface Ref {
  readonly ref: string;
}
/** A duration in milliseconds. */
export interface Ms {
  readonly ms: number;
}
export type TokenValue = number | Dp | Ref | Ms;

const dp = (value: number): Dp => ({ dp: value });
const ref = (name: string): Ref => ({ ref: name });
const ms = (value: number): Ms => ({ ms: value });

// ════════════════════════════════════════════════════════════════════════
// Part 1 — Material 3 tokens
// ════════════════════════════════════════════════════════════════════════

/**
 * Motion physics: springs.
 * Source: Styles/Motion/Overview.txt, Specs tab — md.sys.motion.spring.*
 * (damping and stiffness per scheme) and the table "Web: Convert springs to
 * curves" (cubic-bezier and duration).
 *
 * Spatial springs move things (position, size, rotation, corner radius) and
 * overshoot. Effects springs change colour and opacity and never overshoot.
 */
export const motionSchemes = {
  expressive: {
    fast: {
      spatial: { damping: 0.6, stiffness: 800, curve: [0.42, 1.67, 0.21, 0.9], durationMs: 350 },
      effects: { damping: 1, stiffness: 3800, curve: [0.31, 0.94, 0.34, 1], durationMs: 150 },
    },
    default: {
      spatial: { damping: 0.8, stiffness: 380, curve: [0.38, 1.21, 0.22, 1], durationMs: 500 },
      effects: { damping: 1, stiffness: 1600, curve: [0.34, 0.8, 0.34, 1], durationMs: 200 },
    },
    slow: {
      spatial: { damping: 0.8, stiffness: 200, curve: [0.39, 1.29, 0.35, 0.98], durationMs: 650 },
      effects: { damping: 1, stiffness: 800, curve: [0.34, 0.88, 0.34, 1], durationMs: 300 },
    },
  },
  standard: {
    fast: {
      spatial: { damping: 0.9, stiffness: 1400, curve: [0.27, 1.06, 0.18, 1], durationMs: 350 },
      effects: { damping: 1, stiffness: 3800, curve: [0.31, 0.94, 0.34, 1], durationMs: 150 },
    },
    default: {
      spatial: { damping: 0.9, stiffness: 700, curve: [0.27, 1.06, 0.18, 1], durationMs: 500 },
      effects: { damping: 1, stiffness: 1600, curve: [0.34, 0.8, 0.34, 1], durationMs: 200 },
    },
    slow: {
      spatial: { damping: 0.9, stiffness: 300, curve: [0.27, 1.06, 0.18, 1], durationMs: 750 },
      effects: { damping: 1, stiffness: 800, curve: [0.34, 0.88, 0.34, 1], durationMs: 300 },
    },
  },
} as const satisfies Record<string, Record<string, Record<string, Spring>>>;

export interface Spring {
  readonly damping: number;
  readonly stiffness: number;
  readonly curve: CubicBezier;
  readonly durationMs: number;
}
export type MotionScheme = keyof typeof motionSchemes;
export type SpringSpeed = "fast" | "default" | "slow";
export type SpringKind = "spatial" | "effects";

/**
 * The scheme is chosen for the whole product, not per token (Overview.txt:
 * "the expressive scheme isn't part of the token itself"). Expressive is the
 * documentation's recommendation for most situations.
 */
export const motionScheme: MotionScheme = "expressive";
export const springs = motionSchemes[motionScheme];

/**
 * Legacy easing, still prescribed for enter/exit transitions.
 * Source: Styles/Motion/Easing-And-Duration.txt, Tokens & specs tab —
 * md.sys.motion.easing.* and the CSS rows of the easing tables. On the web
 * `emphasized` has no curve of its own and resolves to `standard`.
 */
export const easing = {
  emphasized: [0.2, 0, 0, 1],
  "emphasized-accelerate": [0.3, 0, 0.8, 0.15],
  "emphasized-decelerate": [0.05, 0.7, 0.1, 1],
  standard: [0.2, 0, 0, 1],
  "standard-accelerate": [0.3, 0, 1, 1],
  "standard-decelerate": [0, 0, 0, 1],
  legacy: [0.4, 0, 0.2, 1],
  "legacy-accelerate": [0.4, 0, 1, 1],
  "legacy-decelerate": [0, 0, 0.2, 1],
  linear: [0, 0, 1, 1],
} as const satisfies Record<string, CubicBezier>;
export type EasingName = keyof typeof easing;

/** An easing as a CSS value, for animation that script drives. */
export function easingCss(name: EasingName): string {
  return `cubic-bezier(${easing[name].join(", ")})`;
}

/** Source: Styles/Motion/Easing-And-Duration.txt — md.sys.motion.duration.* (ms). */
export const duration = {
  short1: 50,
  short2: 100,
  short3: 150,
  short4: 200,
  medium1: 250,
  medium2: 300,
  medium3: 350,
  medium4: 400,
  long1: 450,
  long2: 500,
  long3: 550,
  long4: 600,
  "extra-long1": 700,
  "extra-long2": 800,
  "extra-long3": 900,
  "extra-long4": 1000,
} as const;
export type DurationName = keyof typeof duration;

/**
 * Source: Styles/Motion/Easing-And-Duration.txt, "Suggested easing and
 * duration pairs". Transitions (a component entering or leaving the screen)
 * use these; component state changes use the springs.
 */
export const transitionPairs = {
  /** Begin and end on screen: 500ms. */
  emphasized: { easing: "emphasized", duration: "long2" },
  /** Enter the screen: 400ms. */
  "emphasized-decelerate": { easing: "emphasized-decelerate", duration: "medium4" },
  /** Exit the screen: 200ms. */
  "emphasized-accelerate": { easing: "emphasized-accelerate", duration: "short4" },
  /** Begin and end on screen: 300ms. */
  standard: { easing: "standard", duration: "medium2" },
  /** Enter the screen: 250ms. */
  "standard-decelerate": { easing: "standard-decelerate", duration: "medium1" },
  /** Exit the screen: 200ms. */
  "standard-accelerate": { easing: "standard-accelerate", duration: "short4" },
} as const satisfies Record<string, { easing: EasingName; duration: DurationName }>;
export type TransitionPairName = keyof typeof transitionPairs;

/**
 * Corner radius scale in dp. Source: Styles/Shape.txt, Corner radius scale
 * tab — md.sys.shape.corner-value.* and md.sys.shape.corner.full ("fully
 * rounded", a shape family rather than a number). A corner that morphs never
 * starts or ends at `full`; see fullCornerPx.
 */
export const shapeCorner = {
  none: 0,
  "extra-small": 4,
  small: 8,
  medium: 12,
  large: 16,
  "large-increased": 20,
  "extra-large": 28,
  "extra-large-increased": 32,
  "extra-extra-large": 48,
  full: "full",
} as const;
export type ShapeCornerName = keyof typeof shapeCorner;

/**
 * Source: Foundations/Interaction/States.txt, State layers tab —
 * md.sys.state.*.state-layer-opacity.
 */
export const stateLayerOpacity = {
  hover: 0.08,
  focus: 0.1,
  pressed: 0.1,
  dragged: 0.16,
  disabled: 0.38,
} as const;

/**
 * Keyboard focus indicator in dp. Source: Styles/Spacing.txt, Tokens tab —
 * md.sys.state.focus-indicator.*. The component token sets colour it
 * md.sys.color.secondary (md.comp.*.focus.indicator.color); the one exception
 * is the outlined text field in its error state, which uses md.sys.color.error.
 */
export const focusIndicator = {
  thickness: 3,
  "outer-offset": 2,
  "inner-offset": -3,
} as const;

/** Elevation levels in dp. Source: Styles/Elevation.txt, Tokens tab — md.sys.elevation.level*. */
export const elevation = {
  level0: 0,
  level1: 1,
  level2: 3,
  level3: 6,
  level4: 8,
  level5: 12,
} as const;
export type ElevationLevel = keyof typeof elevation;

/** Source: Styles/Typography.txt, Type scale & tokens tab — md.ref.typeface.weight-*. */
export const typefaceWeight = {
  regular: 400,
  medium: 500,
  semibold: 600,
  bold: 700,
} as const;
export type TypefaceWeight = keyof typeof typefaceWeight;

/**
 * Source: Styles/Typography.txt — md.ref.typeface.variable.plain / .brand
 * ("3P: Roboto Flex") and the Fonts tab's fallback order "Roboto Flex,
 * Roboto, Noto Sans". The first entry is the family name the bundled
 * @fontsource-variable/roboto-flex package registers.
 */
export const typeface = {
  plain: ["Roboto Flex Variable", "Roboto Flex", "Roboto", "Noto Sans"],
  brand: ["Roboto Flex Variable", "Roboto Flex", "Roboto", "Noto Sans"],
} as const;
export type TypefaceRole = keyof typeof typeface;

export interface TypeStyle {
  readonly font: TypefaceRole;
  /** Font size in px (the documentation's pt). */
  readonly size: number;
  /** Line height in px. */
  readonly lineHeight: number;
  readonly weight: TypefaceWeight;
  /** Tracking in px. Zero throughout the variable-font type scale. */
  readonly tracking: number;
}

/**
 * The type scale for variable fonts: 15 baseline styles and their 15
 * emphasized counterparts.
 * Source: Styles/Typography.txt, Type scale & tokens tab — token sets
 * "Type scale - Variable" (md.sys.typescale.variable.*) and "Type scale -
 * Variable Emphasized" (md.sys.typescale.variable.emphasized.*). The app ships
 * Roboto Flex Variable, so this set applies rather than the static-font one.
 */
export const typescale = {
  baseline: {
    "display-large": { font: "brand", size: 57, lineHeight: 64, weight: "regular", tracking: 0 },
    "display-medium": { font: "brand", size: 45, lineHeight: 52, weight: "regular", tracking: 0 },
    "display-small": { font: "brand", size: 36, lineHeight: 44, weight: "regular", tracking: 0 },
    "headline-large": { font: "brand", size: 32, lineHeight: 40, weight: "regular", tracking: 0 },
    "headline-medium": { font: "brand", size: 28, lineHeight: 36, weight: "regular", tracking: 0 },
    "headline-small": { font: "brand", size: 24, lineHeight: 32, weight: "regular", tracking: 0 },
    "title-large": { font: "brand", size: 22, lineHeight: 28, weight: "regular", tracking: 0 },
    "title-medium": { font: "plain", size: 16, lineHeight: 24, weight: "medium", tracking: 0 },
    "title-small": { font: "plain", size: 14, lineHeight: 20, weight: "medium", tracking: 0 },
    "body-large": { font: "plain", size: 16, lineHeight: 24, weight: "regular", tracking: 0 },
    "body-medium": { font: "plain", size: 14, lineHeight: 20, weight: "regular", tracking: 0 },
    "body-small": { font: "plain", size: 12, lineHeight: 16, weight: "regular", tracking: 0 },
    "label-large": { font: "plain", size: 14, lineHeight: 20, weight: "medium", tracking: 0 },
    "label-medium": { font: "plain", size: 12, lineHeight: 16, weight: "medium", tracking: 0 },
    "label-small": { font: "plain", size: 11, lineHeight: 16, weight: "medium", tracking: 0 },
  },
  emphasized: {
    "display-large": { font: "brand", size: 57, lineHeight: 64, weight: "medium", tracking: 0 },
    "display-medium": { font: "brand", size: 45, lineHeight: 52, weight: "medium", tracking: 0 },
    "display-small": { font: "brand", size: 36, lineHeight: 44, weight: "medium", tracking: 0 },
    "headline-large": { font: "brand", size: 32, lineHeight: 40, weight: "medium", tracking: 0 },
    "headline-medium": { font: "brand", size: 28, lineHeight: 36, weight: "medium", tracking: 0 },
    "headline-small": { font: "brand", size: 24, lineHeight: 32, weight: "medium", tracking: 0 },
    "title-large": { font: "brand", size: 22, lineHeight: 28, weight: "medium", tracking: 0 },
    "title-medium": { font: "plain", size: 16, lineHeight: 24, weight: "semibold", tracking: 0 },
    "title-small": { font: "plain", size: 14, lineHeight: 20, weight: "semibold", tracking: 0 },
    "body-large": { font: "plain", size: 16, lineHeight: 24, weight: "medium", tracking: 0 },
    "body-medium": { font: "plain", size: 14, lineHeight: 20, weight: "medium", tracking: 0 },
    "body-small": { font: "plain", size: 12, lineHeight: 16, weight: "medium", tracking: 0 },
    "label-large": { font: "plain", size: 14, lineHeight: 20, weight: "semibold", tracking: 0 },
    "label-medium": { font: "plain", size: 12, lineHeight: 16, weight: "semibold", tracking: 0 },
    "label-small": { font: "plain", size: 11, lineHeight: 16, weight: "semibold", tracking: 0 },
  },
} as const satisfies Record<"baseline" | "emphasized", Record<string, TypeStyle>>;
export type TypeStyleName = keyof typeof typescale.baseline;

/** Spacing in dp. Source: Styles/Spacing.txt, Tokens tab — md.sys.measurement.space*. */
export const space = {
  space0: 0,
  space25: 2,
  space50: 4,
  space75: 6,
  space100: 8,
  space125: 10,
  space150: 12,
  space175: 14,
  space200: 16,
  space250: 20,
  space300: 24,
  space400: 32,
  space450: 36,
  space500: 40,
  space600: 48,
  space700: 56,
  space800: 64,
  space900: 72,
} as const;
export type SpaceName = keyof typeof space;

/**
 * Lower bound of each window size class in dp.
 * Source: Foundations/Layout/Breakpoints.txt — compact under 600, medium
 * 600–839, expanded 840–1199, large 1200–1599, extra-large 1600 and up.
 */
export const windowSizeClass = {
  compact: 0,
  medium: 600,
  expanded: 840,
  large: 1200,
  "extra-large": 1600,
} as const;
export type WindowSizeClass = keyof typeof windowSizeClass;

/** The window size class a width in px falls into. */
export function windowSizeClassOf(width: number): WindowSizeClass {
  let match: WindowSizeClass = "compact";
  for (const [name, min] of Object.entries(windowSizeClass) as [WindowSizeClass, number][]) {
    if (width >= min) match = name;
  }
  return match;
}

/**
 * Component tokens, keyed by the documentation's token name. Only tokens
 * with a component-specific value are listed, plus the shape, elevation and
 * spacing references a primitive needs; colour roles are applied directly in
 * the primitives (`var(--md-sys-color-*)`), each next to a comment naming
 * the token set it follows.
 * Source: the Specs tab of the page named above each group.
 */
export const componentTokens = {
  // Components/Buttons.txt — token sets "Button - Size - *" and "Button - Color - *"
  "md.comp.button.xsmall.container.height": dp(32),
  "md.comp.button.xsmall.icon.size": dp(20),
  "md.comp.button.xsmall.leading-space": dp(12),
  "md.comp.button.xsmall.trailing-space": dp(12),
  "md.comp.button.xsmall.icon-label-space": ref("md.sys.measurement.space50"),
  "md.comp.button.xsmall.outlined.outline.width": dp(1),
  "md.comp.button.xsmall.container.shape.square": ref("md.sys.shape.corner.medium"),
  "md.comp.button.xsmall.pressed.container.shape": ref("md.sys.shape.corner.small"),
  "md.comp.button.small.container.height": dp(40),
  "md.comp.button.small.icon.size": dp(20),
  "md.comp.button.small.leading-space": ref("md.sys.measurement.space200"),
  "md.comp.button.small.trailing-space": ref("md.sys.measurement.space200"),
  "md.comp.button.small.icon-label-space": ref("md.sys.measurement.space100"),
  "md.comp.button.small.outlined.outline.width": dp(1),
  "md.comp.button.small.container.shape.square": ref("md.sys.shape.corner.medium"),
  "md.comp.button.small.pressed.container.shape": ref("md.sys.shape.corner.small"),
  "md.comp.button.medium.container.height": dp(56),
  "md.comp.button.medium.icon.size": dp(24),
  "md.comp.button.medium.leading-space": ref("md.sys.measurement.space300"),
  "md.comp.button.medium.trailing-space": ref("md.sys.measurement.space300"),
  "md.comp.button.medium.icon-label-space": ref("md.sys.measurement.space100"),
  "md.comp.button.medium.outlined.outline.width": dp(1),
  "md.comp.button.medium.container.shape.square": ref("md.sys.shape.corner.large"),
  "md.comp.button.medium.pressed.container.shape": ref("md.sys.shape.corner.medium"),
  "md.comp.button.large.container.height": dp(96),
  "md.comp.button.large.icon.size": dp(32),
  "md.comp.button.large.leading-space": ref("md.sys.measurement.space600"),
  "md.comp.button.large.trailing-space": ref("md.sys.measurement.space600"),
  "md.comp.button.large.icon-label-space": ref("md.sys.measurement.space150"),
  "md.comp.button.large.outlined.outline.width": dp(2),
  "md.comp.button.large.container.shape.square": ref("md.sys.shape.corner.extra-large"),
  "md.comp.button.large.pressed.container.shape": ref("md.sys.shape.corner.large"),
  "md.comp.button.xlarge.container.height": dp(136),
  "md.comp.button.xlarge.icon.size": dp(40),
  "md.comp.button.xlarge.leading-space": ref("md.sys.measurement.space800"),
  "md.comp.button.xlarge.trailing-space": ref("md.sys.measurement.space800"),
  "md.comp.button.xlarge.icon-label-space": ref("md.sys.measurement.space200"),
  "md.comp.button.xlarge.outlined.outline.width": dp(3),
  "md.comp.button.xlarge.container.shape.square": ref("md.sys.shape.corner.extra-large"),
  "md.comp.button.xlarge.pressed.container.shape": ref("md.sys.shape.corner.large"),
  "md.comp.button.filled.disabled.container.opacity": 0.1,
  "md.comp.button.filled.disabled.label-text.opacity": 0.38,
  "md.comp.button.filled.disabled.icon.opacity": 0.38,
  "md.comp.button.elevated.container.elevation": ref("md.sys.elevation.level1"),
  "md.comp.button.elevated.hovered.container.elevation": ref("md.sys.elevation.level2"),
  "md.comp.button.filled.hovered.container.elevation": ref("md.sys.elevation.level1"),
  "md.comp.button.tonal.hovered.container.elevation": ref("md.sys.elevation.level1"),

  // Components/Icon-Buttons.txt — token sets "Icon button - Size - *" and "- Color - *"
  "md.comp.icon-button.xsmall.container.height": dp(32),
  "md.comp.icon-button.xsmall.icon.size": dp(20),
  "md.comp.icon-button.xsmall.narrow.leading-space": ref("md.sys.measurement.space50"),
  "md.comp.icon-button.xsmall.default.leading-space": ref("md.sys.measurement.space75"),
  "md.comp.icon-button.xsmall.wide.leading-space": ref("md.sys.measurement.space125"),
  "md.comp.icon-button.xsmall.outlined.outline.width": dp(1),
  "md.comp.icon-button.xsmall.container.shape.square": ref("md.sys.shape.corner.medium"),
  "md.comp.icon-button.xsmall.pressed.container.shape": ref("md.sys.shape.corner.small"),
  "md.comp.icon-button.xsmall.selected.container.shape.round": ref("md.sys.shape.corner.medium"),
  "md.comp.icon-button.small.container.height": dp(40),
  "md.comp.icon-button.small.icon.size": dp(24),
  "md.comp.icon-button.small.narrow.leading-space": ref("md.sys.measurement.space50"),
  "md.comp.icon-button.small.default.leading-space": ref("md.sys.measurement.space100"),
  "md.comp.icon-button.small.wide.leading-space": ref("md.sys.measurement.space175"),
  "md.comp.icon-button.small.outlined.outline.width": dp(1),
  "md.comp.icon-button.small.container.shape.square": ref("md.sys.shape.corner.medium"),
  "md.comp.icon-button.small.pressed.container.shape": ref("md.sys.shape.corner.small"),
  "md.comp.icon-button.small.selected.container.shape.round": ref("md.sys.shape.corner.medium"),
  "md.comp.icon-button.medium.container.height": dp(56),
  "md.comp.icon-button.medium.icon.size": dp(24),
  "md.comp.icon-button.medium.narrow.leading-space": ref("md.sys.measurement.space150"),
  "md.comp.icon-button.medium.default.leading-space": ref("md.sys.measurement.space200"),
  "md.comp.icon-button.medium.wide.leading-space": ref("md.sys.measurement.space300"),
  "md.comp.icon-button.medium.outlined.outline.width": dp(1),
  "md.comp.icon-button.medium.container.shape.square": ref("md.sys.shape.corner.large"),
  "md.comp.icon-button.medium.pressed.container.shape": ref("md.sys.shape.corner.medium"),
  "md.comp.icon-button.medium.selected.container.shape.round": ref("md.sys.shape.corner.large"),
  "md.comp.icon-button.large.container.height": dp(96),
  "md.comp.icon-button.large.icon.size": dp(32),
  "md.comp.icon-button.large.narrow.leading-space": ref("md.sys.measurement.space200"),
  "md.comp.icon-button.large.default.leading-space": ref("md.sys.measurement.space400"),
  "md.comp.icon-button.large.wide.leading-space": ref("md.sys.measurement.space600"),
  "md.comp.icon-button.large.outlined.outline.width": dp(2),
  "md.comp.icon-button.large.container.shape.square": ref("md.sys.shape.corner.extra-large"),
  "md.comp.icon-button.large.pressed.container.shape": ref("md.sys.shape.corner.large"),
  "md.comp.icon-button.large.selected.container.shape.round": ref(
    "md.sys.shape.corner.extra-large",
  ),
  "md.comp.icon-button.xlarge.container.height": dp(136),
  "md.comp.icon-button.xlarge.icon.size": dp(40),
  "md.comp.icon-button.xlarge.narrow.leading-space": ref("md.sys.measurement.space400"),
  "md.comp.icon-button.xlarge.default.leading-space": ref("md.sys.measurement.space600"),
  "md.comp.icon-button.xlarge.wide.leading-space": ref("md.sys.measurement.space900"),
  "md.comp.icon-button.xlarge.outlined.outline.width": dp(3),
  "md.comp.icon-button.xlarge.container.shape.square": ref("md.sys.shape.corner.extra-large"),
  "md.comp.icon-button.xlarge.pressed.container.shape": ref("md.sys.shape.corner.large"),
  "md.comp.icon-button.xlarge.selected.container.shape.round": ref(
    "md.sys.shape.corner.extra-large",
  ),
  "md.comp.icon-button.filled.disabled.container.opacity": 0.1,
  "md.comp.icon-button.filled.disabled.icon.opacity": 0.38,

  // Components/Text-Fields.txt — token set "Text field - Outlined"
  "md.comp.outlined-text-field.container.height": dp(56),
  "md.comp.outlined-text-field.container.shape": ref("md.sys.shape.corner.extra-small"),
  "md.comp.outlined-text-field.outline.width": dp(1),
  "md.comp.outlined-text-field.hover.outline.width": dp(1),
  "md.comp.outlined-text-field.focus.outline.width": dp(3),
  "md.comp.outlined-text-field.disabled.outline.width": dp(1),
  "md.comp.outlined-text-field.disabled.outline.opacity": 0.12,
  "md.comp.outlined-text-field.disabled.label-text.opacity": 0.38,
  "md.comp.outlined-text-field.disabled.input-text.opacity": 0.38,
  "md.comp.outlined-text-field.disabled.supporting-text.opacity": 0.38,
  "md.comp.outlined-text-field.disabled.leading-icon.opacity": 0.38,
  "md.comp.outlined-text-field.disabled.trailing-icon.opacity": 0.38,
  "md.comp.outlined-text-field.leading-icon.size": dp(24),
  "md.comp.outlined-text-field.trailing-icon.size": dp(24),

  // Components/Dialogs.txt — token set "Dialog - Basic"
  "md.comp.dialog.container.shape": ref("md.sys.shape.corner.extra-large"),
  "md.comp.dialog.container.elevation": ref("md.sys.elevation.level3"),
  "md.comp.dialog.with-icon.icon.size": dp(24),

  // Components/Menus.txt — token sets "Menus - Common" and "Menus - Color - Standard"
  // (the expressive vertical menu), and the divider of "Menu (baseline)"
  "md.comp.menus.container.shape": ref("md.sys.shape.corner.large"),
  "md.comp.menus.container.elevation": ref("md.sys.elevation.level2"),
  "md.comp.menus.gap": ref("md.sys.measurement.space25"),
  "md.comp.menus.group.padding": ref("md.sys.measurement.space25"),
  "md.comp.menus.menu-item.height": dp(44),
  "md.comp.menus.menu-item.top-space": ref("md.sys.measurement.space100"),
  "md.comp.menus.menu-item.bottom-space": ref("md.sys.measurement.space100"),
  "md.comp.menus.menu-item.leading-space": ref("md.sys.measurement.space200"),
  "md.comp.menus.menu-item.trailing-space": ref("md.sys.measurement.space200"),
  "md.comp.menus.menu-item.between-space": ref("md.sys.measurement.space150"),
  "md.comp.menus.menu-item.leading-icon.size": dp(20),
  "md.comp.menus.menu-item.trailing-icon.size": dp(20),
  "md.comp.menus.menu-item.shape": ref("md.sys.shape.corner.extra-small"),
  "md.comp.menus.menu-item.first-child.shape": ref("md.sys.shape.corner.medium"),
  "md.comp.menus.menu-item.last-child.shape": ref("md.sys.shape.corner.medium"),
  "md.comp.menus.menu-item.selected.shape": ref("md.sys.shape.corner.medium"),
  "md.comp.menus.standard.menu-item.disabled.label-text.opacity": 0.38,
  "md.comp.menus.standard.menu-item.disabled.leading-icon.opacity": 0.38,
  "md.comp.menu.divider.height": dp(1),

  // Components/Snackbar.txt — token set "Snackbars"
  "md.comp.snackbar.container.shape": ref("md.sys.shape.corner.extra-small"),
  "md.comp.snackbar.container.elevation": ref("md.sys.elevation.level3"),
  "md.comp.snackbar.with-single-line.container.height": dp(48),
  "md.comp.snackbar.with-two-lines.container.height": dp(68),
  "md.comp.snackbar.icon.size": dp(24),

  // Components/Switch.txt — token set "Switch"
  "md.comp.switch.track.height": dp(32),
  "md.comp.switch.track.width": dp(52),
  "md.comp.switch.track.outline.width": dp(2),
  "md.comp.switch.unselected.handle.height": dp(16),
  "md.comp.switch.unselected.handle.width": dp(16),
  "md.comp.switch.selected.handle.height": dp(24),
  "md.comp.switch.selected.handle.width": dp(24),
  "md.comp.switch.with-icon.handle.height": dp(24),
  "md.comp.switch.with-icon.handle.width": dp(24),
  "md.comp.switch.pressed.handle.height": dp(28),
  "md.comp.switch.pressed.handle.width": dp(28),
  "md.comp.switch.handle.elevation": ref("md.sys.elevation.level1"),
  "md.comp.switch.state-layer.size": dp(40),
  "md.comp.switch.selected.icon.size": dp(16),
  "md.comp.switch.unselected.icon.size": dp(16),
  "md.comp.switch.disabled.track.opacity": 0.12,
  "md.comp.switch.disabled.unselected.handle.opacity": 0.38,
  "md.comp.switch.disabled.selected.handle.opacity": 1,
  "md.comp.switch.disabled.selected.icon.opacity": 0.38,
  "md.comp.switch.disabled.unselected.icon.opacity": 0.38,

  // Components/Sliders.txt — token sets "Slider" and "Slider - Size - Xsmall"
  "md.comp.slider.active.track.height": dp(16),
  "md.comp.slider.inactive.track.height": dp(16),
  "md.comp.slider.xsmall.active.track.shape.leading": dp(8),
  "md.comp.slider.xsmall.inactive.track.shape.trailing": dp(8),
  "md.comp.slider.handle.height": dp(44),
  "md.comp.slider.handle.width": dp(4),
  "md.comp.slider.hover.handle.width": dp(4),
  "md.comp.slider.focus.handle.width": dp(2),
  "md.comp.slider.pressed.handle.width": dp(2),
  "md.comp.slider.disabled.handle.width": dp(4),
  "md.comp.slider.active.handle.leading-space": ref("md.sys.measurement.space75"),
  "md.comp.slider.active.handle.trailing-space": ref("md.sys.measurement.space75"),
  "md.comp.slider.stop-indicator.size": dp(4),
  "md.comp.slider.stop-indicator.trailing-space": ref("md.sys.measurement.space50"),
  "md.comp.slider.disabled.active.track.opacity": 0.38,
  "md.comp.slider.disabled.inactive.track.opacity": 0.12,
  "md.comp.slider.disabled.handle.opacity": 0.38,

  // Components/Cards.txt — token sets "Card - Elevated", "- Filled", "- Outlined"
  "md.comp.elevated-card.container.shape": ref("md.sys.shape.corner.medium"),
  "md.comp.elevated-card.container.elevation": ref("md.sys.elevation.level1"),
  "md.comp.elevated-card.hover.container.elevation": ref("md.sys.elevation.level2"),
  "md.comp.elevated-card.disabled.container.opacity": 0.38,
  "md.comp.filled-card.container.shape": ref("md.sys.shape.corner.medium"),
  "md.comp.filled-card.hover.container.elevation": ref("md.sys.elevation.level1"),
  "md.comp.filled-card.disabled.container.opacity": 0.38,
  "md.comp.outlined-card.container.shape": ref("md.sys.shape.corner.medium"),
  "md.comp.outlined-card.outline.width": dp(1),
  "md.comp.outlined-card.hover.container.elevation": ref("md.sys.elevation.level1"),
  "md.comp.outlined-card.disabled.outline.opacity": 0.12,

  // Components/Loading-Indicator.txt — token set "Loading indicator"
  "md.comp.loading-indicator.active-indicator.size": dp(38),
  "md.comp.loading-indicator.container.height": dp(48),
  "md.comp.loading-indicator.container.width": dp(48),
  "md.comp.loading-indicator.container.shape": ref("md.sys.shape.corner.full"),

  // Components/Progress-Indicators.txt — token set "Progress indicator - Linear"
  "md.comp.progress-indicator.linear.height": dp(4),
  "md.comp.progress-indicator.linear.active-indicator.thickness": dp(4),
  "md.comp.progress-indicator.linear.track.thickness": dp(4),
  "md.comp.progress-indicator.linear.stop-indicator.size": dp(4),
  "md.comp.progress-indicator.linear.track-active-indicator-space": ref(
    "md.sys.measurement.space50",
  ),
  "md.comp.progress-indicator.linear.stop-indicator.trailing-space": ref(
    "md.sys.measurement.space0",
  ),

  // Components/Badges.txt — token set "Badges"
  "md.comp.badge.size": dp(6),
  "md.comp.badge.large.size": dp(16),

  // Components/Tooltips.txt — token set "Tooltip - Plain"
  "md.comp.plain-tooltip.container.shape": ref("md.sys.shape.corner.extra-small"),

  // Components/Divider.txt — token set "Divider"
  "md.comp.divider.thickness": dp(1),

  // Components/Lists.txt — token set "List - Common" (the expressive list item)
  "md.comp.list.container.shape": ref("md.sys.shape.corner.large"),
  "md.comp.list.list-item.one-line.container.height": dp(56),
  "md.comp.list.list-item.two-line.container.height": dp(72),
  "md.comp.list.list-item.three-line.container.height": dp(88),
  "md.comp.list.list-item.leading-space": ref("md.sys.measurement.space200"),
  "md.comp.list.list-item.trailing-space": ref("md.sys.measurement.space200"),
  "md.comp.list.list-item.top-space": ref("md.sys.measurement.space125"),
  "md.comp.list.list-item.bottom-space": ref("md.sys.measurement.space125"),
  "md.comp.list.list-item.between-space": ref("md.sys.measurement.space150"),
  "md.comp.list.segmented.gap": ref("md.sys.measurement.space25"),
  "md.comp.list.list-item.leading-avatar.size": dp(40),
  "md.comp.list.list-item.leading-icon.size": dp(24),
  "md.comp.list.list-item.trailing-icon.size": dp(24),
  "md.comp.list.list-item.container.expressive.shape": ref("md.sys.shape.corner.extra-small"),
  "md.comp.list.list-item.hovered.container.expressive.shape": ref("md.sys.shape.corner.medium"),
  "md.comp.list.list-item.focused.container.expressive.shape": ref("md.sys.shape.corner.large"),
  "md.comp.list.list-item.pressed.container.expressive.shape": ref("md.sys.shape.corner.large"),
  "md.comp.list.list-item.selected.container.expressive.shape": ref("md.sys.shape.corner.large"),
  "md.comp.list.list-item.disabled.label-text.opacity": 0.38,
  "md.comp.list.list-item.disabled.leading-icon.opacity": 0.38,

  // Components/Navigation-Drawer.txt — token set "Navigation drawer" (the modal drawer).
  // Its container shape, md.sys.shape.corner.large.end, is the large corner on
  // the two trailing corners; the drawer applies it to those corners itself.
  "md.comp.navigation-drawer.container.width": dp(360),
  "md.comp.navigation-drawer.modal.container.elevation": ref("md.sys.elevation.level1"),

  // Components/App-Bars.txt — token sets "App bar - Common" and "App bar - Size - Small"
  // (the expressive small app bar and the search app bar)
  "md.comp.app-bar.avatar.size": dp(32),
  "md.comp.app-bar.icon.size": dp(24),
  "md.comp.app-bar.leading-space": ref("md.sys.measurement.space50"),
  "md.comp.app-bar.trailing-space": ref("md.sys.measurement.space50"),
  "md.comp.app-bar.icon-button-space": ref("md.sys.measurement.space0"),
  "md.comp.app-bar.search.leading-space": ref("md.sys.measurement.space100"),
  "md.comp.app-bar.search.trailing-space": ref("md.sys.measurement.space100"),
  "md.comp.app-bar.small.container.height": dp(64),
  "md.comp.app-bar.small.search.container.height": dp(56),
  "md.comp.app-bar.small.search.container.shape": ref("md.sys.shape.corner.full"),
} as const satisfies Record<string, TokenValue>;
export type ComponentTokenName = keyof typeof componentTokens;

/**
 * A component token as a number of px, for script that has to do the same
 * arithmetic as the stylesheet. Follows a reference to the spacing scale,
 * the corner scale or the elevation levels.
 */
export function tokenDp(name: ComponentTokenName): number {
  const value = componentTokens[name] as TokenValue;
  if (typeof value === "number") return value;
  if ("dp" in value) return value.dp;
  if (!("ref" in value)) throw new Error(`${name} is not a length`);
  const key = value.ref.slice(value.ref.lastIndexOf(".") + 1);
  const scale: Record<string, number | string> = value.ref.startsWith("md.sys.measurement.")
    ? space
    : value.ref.startsWith("md.sys.elevation.")
      ? elevation
      : shapeCorner;
  const resolved = scale[key];
  if (typeof resolved !== "number") throw new Error(`${name} does not resolve to a length`);
  return resolved;
}

// ════════════════════════════════════════════════════════════════════════
// Part 2 — values the documentation states without a token name
// ════════════════════════════════════════════════════════════════════════

/**
 * Rendered as `--md-spec-<key>`. Each value is quoted from a measurement
 * table or from prose on the page named beside it.
 */
export const specValues = {
  // Styles/Elevation.txt: "Scrims use the scrim color role at an opacity of 32%."
  "scrim-opacity": 0.32,

  // Components/Buttons.txt and Icon-Buttons.txt, Target areas: "must have a
  // target size of 48x48dp or larger"; States.txt: "the interactive target
  // size is 48dp".
  "target-size": dp(48),

  // Components/Dialogs.txt, Basic dialog measurements
  "dialog-container-min-width": dp(280),
  "dialog-container-max-width": dp(560),
  "dialog-padding": dp(24),
  "dialog-padding-between-buttons": dp(8),
  "dialog-padding-between-title-and-body": dp(16),
  "dialog-padding-between-icon-and-title": dp(16),
  "dialog-padding-between-body-and-actions": dp(24),

  // Components/Text-Fields.txt, Outlined text field measurements
  "text-field-padding": dp(16),
  "text-field-padding-with-icons": dp(12),
  "text-field-padding-between-icon-and-text": dp(16),
  "text-field-supporting-text-top-padding": dp(4),
  "text-field-populated-label-padding": dp(4),

  // Components/Menus.txt, Menu (baseline) measurements — the only place the
  // page gives a container width and divider padding
  "menu-container-min-width": dp(112),
  "menu-container-max-width": dp(280),
  "menu-divider-vertical-padding": dp(8),

  // Components/Cards.txt, Measurements
  "card-padding": dp(16),
  "card-padding-between-cards": dp(8),

  // Components/Badges.txt, Measurements
  "badge-large-max-width": dp(34),
  "badge-large-padding": dp(4),
  // "distance from top trailing icon corner to bottom leading badge corner
  // (HxW)": 6x6dp for the small badge, 14x12dp for the large one
  "badge-small-offset": dp(6),
  "badge-large-offset-block": dp(14),
  "badge-large-offset-inline": dp(12),

  // Components/Loading-Indicator.txt, Responsive layout: "can range in size
  // from 24–240dp"
  "loading-indicator-size-min": dp(24),
  "loading-indicator-size-max": dp(240),

  // Components/Tooltips.txt, Plain tooltip measurements, and Guidelines:
  // "disappear 1.5 seconds after navigating away from the target region"
  "plain-tooltip-container-height": dp(24),
  "plain-tooltip-padding": dp(8),
  "plain-tooltip-linger": ms(1500),

  // Components/Divider.txt, Measurements
  "divider-inset": dp(16),

  // Components/Lists.txt, Shape morphing: "Unselected corner radius: 4dp
  // inner, 16dp outer"
  "list-item-outer-corner": dp(16),

  // Components/Side-Sheets.txt, Modal side sheet measurements
  "side-sheet-max-width": dp(400),

  // Foundations/Layout/Breakpoints.txt: margins of 16dp in compact windows
  // and 24dp in every larger class; 24dp between panes; a fixed pane of 360dp
  // (expanded) or 412dp (large and extra-large)
  "layout-margin-compact": dp(16),
  "layout-margin": dp(24),
  "layout-pane-spacer": dp(24),
  "layout-fixed-pane-width": dp(360),
  "layout-fixed-pane-width-large": dp(412),

  // Styles/Icons.txt: supported optical sizes "20dp, 24dp, 40dp, and 48dp";
  // "the regular weight (400)"; "the default grade for a dark icon on a light
  // background is 0, and -25 for a light icon on a dark background"
  "icon-size-min": dp(20),
  "icon-size": dp(24),
  "icon-size-max": dp(48),
  "icon-weight": 400,
  "icon-grade-on-light": 0,
  "icon-grade-on-dark": -25,
} as const satisfies Record<string, TokenValue>;
export type SpecValueName = keyof typeof specValues;

/**
 * Snackbars without an action "can auto-dismiss after 4–10 seconds"
 * (Components/Snackbar.txt). The app uses the short end: its messages are
 * one line and each repeats what the screen already shows.
 */
export const snackbarAutoDismissMs = 4000;

// ════════════════════════════════════════════════════════════════════════
// Part 3 — app-level tokens (not defined by Material)
// ════════════════════════════════════════════════════════════════════════

/**
 * Stacking order. Material defines elevation, not z-index. Everything that
 * covers the window is moved to the end of <body>, so layers of one kind
 * stack in the order they opened.
 */
export const layer = {
  /** In-flow chrome that floats over scrolling content (headers, jump buttons). */
  raised: 100,
  /** Modal layers: dialogs, sheets, drawers, viewers. */
  overlay: 900,
  /** Menus, which may open from inside a modal layer. */
  menu: 1000,
  /** Snackbars, shown above every modal layer. */
  snackbar: 1100,
  /** Tooltips. */
  tooltip: 1200,
} as const;
export type LayerName = keyof typeof layer;

/**
 * Shadow recipes. Material's elevation tokens "have no shadows or color;
 * each platform determines the specific shadows" (Styles/Elevation.txt), so
 * these are the app's: a tight key shadow under a wide ambient one, both in
 * md.sys.color.shadow.
 */
export interface ShadowLayer {
  readonly y: number;
  readonly blur: number;
  readonly spread: number;
  readonly opacity: number;
}
export const shadow = {
  level0: [],
  level1: [
    { y: 1, blur: 2, spread: 0, opacity: 0.3 },
    { y: 1, blur: 3, spread: 1, opacity: 0.15 },
  ],
  level2: [
    { y: 1, blur: 2, spread: 0, opacity: 0.3 },
    { y: 2, blur: 6, spread: 2, opacity: 0.15 },
  ],
  level3: [
    { y: 1, blur: 3, spread: 0, opacity: 0.3 },
    { y: 4, blur: 8, spread: 3, opacity: 0.15 },
  ],
  level4: [
    { y: 2, blur: 3, spread: 0, opacity: 0.3 },
    { y: 6, blur: 10, spread: 4, opacity: 0.15 },
  ],
  level5: [
    { y: 4, blur: 4, spread: 0, opacity: 0.3 },
    { y: 8, blur: 12, spread: 6, opacity: 0.15 },
  ],
} as const satisfies Record<ElevationLevel, readonly ShadowLayer[]>;

/** Roboto Mono is one of Material's default typefaces but has no type-scale token. */
export const monoTypeface = ["Roboto Mono Variable", "Roboto Mono", "Cascadia Code"] as const;
/** System families tried after the Material fallback order. */
export const systemFontFallback = ["Segoe UI", "system-ui", "sans-serif"] as const;

/**
 * The CSS radius that stands for md.sys.shape.corner.full. Fully rounded is
 * a shape family in Material; CSS needs a length that exceeds any component.
 *
 * Shape morphing: this stand-in is only for corners that never animate. A
 * spatial spring overshoots its target by a share of the distance it travels
 * (the expressive fast spring by about 9%). From 9999px to a 12px corner that
 * share is some 900px, so the radius falls far below zero, is drawn as a
 * square corner, and snaps back to 12px at the end. In the other direction
 * the first frame already exceeds half the element's size, so the shape
 * jumps instead of morphing. A corner that morphs therefore has a real length
 * at both ends: fully rounded, for an element whose corners animate, is half
 * its height, computed from the size token that sets the height, as in
 * `--_shape-round: calc(var(--_height) / 2)`. The overshoot is then a pixel
 * of bounce, as Material intends. The same holds for any value on a spatial
 * spring: keep both ends close enough that the overshoot cannot cross a bound
 * (a radius or size below zero, a width that reflows its neighbours).
 * token-usage.ts rejects a rule that animates border-radius and takes a
 * radius from md.sys.shape.corner.full.
 */
export const fullCornerPx = 9999;

/**
 * Motion the documentation leaves to the product. Rendered as `--app-*`.
 */
export const appMotion = {
  /**
   * A dialog or drawer leaving. Emphasized easing, which the page has for what
   * can come back (Easing-And-Duration.txt), is nine tenths of the way out
   * halfway through. The accelerating one it has for other exits would hide
   * the page behind until the end, and that page is what the click asked for.
   */
  "exit-layer": { easing: "emphasized", duration: "short2" },
  /**
   * A dialog, drawer, viewer or menu entering. Whatever a click opens has to
   * be readable within 100ms of it, drawing it included, so the motion must
   * not add to the wait: the 400ms the page suggests with this easing
   * (medium4) hide most of a layer for 140ms, on any computer. It starts
   * halfway, where this easing has the layer 95% open. The screen keeps the
   * first frame until the graphics process has started the animation, 75ms in
   * the app on Windows, so that frame has to be readable by itself.
   */
  "enter-layer": { easing: "emphasized-decelerate", duration: "short4", headStart: "short2" },
  /** The fade that hides the first frames of a snackbar entering. */
  "enter-fade": { easing: "linear", duration: "short2" },
  /** One trip of the indeterminate linear progress indicator. */
  "progress-indeterminate": { easing: "emphasized", duration: "extra-long4" },
  /** One step of the loading indicator's shape sequence. */
  "loading-step": { easing: "emphasized", duration: "extra-long1" },
  /**
   * Half a beat of the record indicator, which fades out and back while a
   * voice note records: a calm one-second breath, not a blink.
   */
  "record-pulse": { easing: "standard", duration: "extra-long4" },
} as const satisfies Record<
  string,
  { easing: EasingName; duration: DurationName; headStart?: DurationName }
>;
export type AppMotionName = keyof typeof appMotion;

/** Distances an entering layer travels, in px. */
export const appDistance = {
  /** A snackbar or tooltip rising into place. */
  "enter-small": 8,
  /** A dialog settling into place. */
  "enter-medium": 24,
} as const;

/** Illustration colours for the small set of hand-drawn message faces. */
export const emojiInk = {
  light: "#fff594",
  sun: "#ffce39",
  shade: "#ff9824",
  cheek: "#ff8052",
  ink: "#442238",
  tongue: "#ff637a",
  heart: "#ff3459",
  ruby: "#dc164d",
  water: "#42bdff",
  white: "#ffffff",
} as const;

export const appValues = {
  /** Widest a column of settings or reading text grows. */
  "content-max-width": dp(760),
  /** Scrollbar thickness. */
  "scrollbar-size": dp(6),
  /** Gap between a button and the menu that hangs from it. */
  "menu-anchor-gap": dp(4),
  /** Closest a menu, snackbar or tooltip comes to the window edge. */
  "window-inset": dp(8),
  /** Distance from the bottom of the window to a snackbar. */
  "snackbar-bottom-inset": dp(40),
  /** Widest a snackbar grows on a large window. */
  "snackbar-max-width": dp(560),
  /** Padding inside a snackbar; the documentation shows it only as a drawing. */
  "snackbar-padding": dp(16),
  /** Wait before a tooltip appears on hover. */
  "tooltip-delay": ms(500),
  /** Gap between a tooltip and its target. */
  "tooltip-gap": dp(4),
  /** Widest a tooltip grows before wrapping. */
  "tooltip-max-width": dp(240),
  /** Room kept around a layer that is revealed by clipping, so its shadow is not cut. */
  "overlay-shadow-clearance": dp(48),
  /** How faint an indicator gets when it pulses instead of moving (reduced motion). */
  "pulse-opacity": 0.38,
  /** The `FILL` axis of an icon at rest; a selected toggle sets it to 1. */
  "icon-fill": 0,
  /** The `opsz` axis of an icon that states no size: the standard 24dp icon. */
  "icon-optical-size": 24,

  /**
   * A block set into a coloured container (a quote, a file row or inline
   * code in a bubble) is the container's content colour at this opacity, and
   * the track of a progress bar there at the second.
   */
  "inset-tint-opacity": 0.08,
  "track-tint-opacity": 0.24,
  /** Keep time and duration readable over both black and white images. */
  "media-veil-opacity": 0.9,

  // ── The conversation ──
  // Chat bubbles, the composer and the device strip are not Material
  // components: the documentation has no measurements for them. These are
  // the app's own, built from the Material scales wherever a step fits.
  /** Widest a bubble grows: about sixty characters of body-large, a comfortable measure. */
  "bubble-max-width": dp(480),
  /** A bubble's share of a conversation column too narrow for that width. */
  "bubble-max-share": 0.84,
  "bubble-padding-block": ref("md.sys.measurement.space100"),
  "bubble-padding-inline": ref("md.sys.measurement.space150"),
  /** A bubble's corners, and the corners on the side where it joins its neighbour in a group. */
  "bubble-corner": ref("md.sys.shape.corner.large-increased"),
  "bubble-corner-joined": ref("md.sys.shape.corner.extra-small"),
  /** Between the bubbles of one group, and between groups. */
  "bubble-gap": ref("md.sys.measurement.space25"),
  "bubble-group-gap": ref("md.sys.measurement.space150"),
  /** Width of a bubble that holds only pictures or video, and the tallest a single one is shown. */
  "bubble-media-width": dp(320),
  "bubble-media-max-height": dp(360),
  /** Height of one row of a picture grid, and the gap between its tiles. */
  "bubble-media-row-height": dp(128),
  "bubble-media-gap": ref("md.sys.measurement.space25"),
  /** Narrowest a file row in a bubble gets before its name is cut short. */
  "file-row-min-width": dp(216),
  /** A picture or file waiting in the composer's attachment tray. */
  "attachment-tile-size": dp(80),
  "attachment-card-width": dp(208),
  /** Tallest the message field grows before it scrolls: seven lines of body-large. */
  "composer-field-max-height": dp(168),
  /** The avatar at the head of a device's own dialog; list and app bar avatars use Material's sizes. */
  "avatar-large-size": dp(56),
  /** Presence mark on an avatar, as a share of the avatar's size, and its smallest size. */
  "presence-share": 0.25,
  "presence-min-size": dp(8),
  /** How long a message stays marked after a reply quote scrolled to it. */
  "highlight-duration": ms(1600),
  /**
   * Messages of a conversation on the page at once (MessageList's render
   * window): how many it opens with, how many scrolling toward either end adds
   * at a time, and the most it keeps before the end furthest from view goes.
   */
  "timeline-window": 50,
  "timeline-window-step": 30,
  "timeline-window-max": 300,
  /**
   * The shortest a message gets: one line of body-large (24dp), the bubble's
   * padding and gap.
   */
  "timeline-row-min-height": dp(42),
  /** Tallest the debug log and a code block in a bubble grow before they scroll. */
  "log-max-height": dp(320),
  /** The fade at the edge of a code block that scrolls sideways: more code lies that way. */
  "code-scroll-fade": ref("md.sys.measurement.space600"),
  /** Side of a swatch in a colour or icon picker. */
  "swatch-size": dp(40),
  /**
   * The share of its size a selection mark (a swatch's ring or check) grows
   * from as it fades in. The ring, 4dp outside a 40dp swatch, starts on the
   * swatch's own edge: 40 / 48.
   */
  "selection-mark-enter-scale": 0.833,
  /** Widest an empty state or the welcome card grows, and the text inside an empty state. */
  "notice-max-width": dp(480),
  "notice-text-max-width": dp(352),

  // ── Voice notes ──
  // A waveform is drawn as thin rounded bars with narrow gaps, the way
  // messengers draw them; the measures are the app's own.
  /** One bar of a waveform, and the gap between two. */
  "voice-bar-width": dp(3),
  "voice-bar-gap": dp(2),
  /** Height of a voice note's waveform in a bubble, and of the live one while recording. */
  "voice-waveform-height": ref("md.sys.measurement.space400"),
  "voice-live-height": ref("md.sys.measurement.space300"),
  /** Width of a voice note's player in a bubble: room for about forty bars. */
  "voice-player-width": dp(280),
  /** The dot that pulses while a voice note records. */
  "record-indicator-size": ref("md.sys.measurement.space125"),
} as const satisfies Record<string, TokenValue>;
export type AppValueName = keyof typeof appValues;

/**
 * The app's static "success" colour, harmonized with the scheme at run time
 * (Styles/Color/Advanced.txt, "Define static colors" and "Harmonize colors").
 * Tones follow the baseline scheme's mapping for an accent group
 * (Styles/Color/Static.txt, md.sys.color.primary … on-primary-container).
 */
export const successColor = {
  source: "#2e9e5b",
  tones: {
    light: { success: 40, onSuccess: 100, successContainer: 90, onSuccessContainer: 30 },
    dark: { success: 80, onSuccess: 20, successContainer: 30, onSuccessContainer: 90 },
  },
} as const;

/**
 * Avatar colours: one per identity hue a device can be given. Material has no
 * such role. Each hue is harmonized with the scheme like the success colour,
 * then taken at one fixed tone in both schemes, as Material's "fixed" accent
 * roles are, so a device keeps its colour when the theme flips; initials and
 * icons on it use the palette's lightest tone. Tone 40 against tone 100 is
 * the pairing of md.sys.color.primary and on-primary in the baseline light
 * scheme, which is where its contrast comes from.
 */
export const avatarColor = {
  sources: ["#6750A4", "#00897B", "#E65100", "#1565C0", "#AD1457", "#558B2F", "#6D4C41", "#546E7A"],
  tones: { avatar: 40, onAvatar: 100 },
} as const;

/**
 * Colour roles of the default theme, so the first frame is fully themed
 * before any script runs. Produced by `generateColorTokens` for
 * `DEFAULT_THEME` (seed #6750A4, Tonal Spot variant); `m3-color.test.ts`
 * fails when the generator and this table disagree and prints the new table.
 */
export const defaultSchemeColors = {
  dark: {
    primary: "#cdc0ec",
    onPrimary: "#443a5f",
    primaryContainer: "#574d72",
    onPrimaryContainer: "#e9deff",
    secondary: "#cbc2db",
    onSecondary: "#433d51",
    secondaryContainer: "#3e384c",
    onSecondaryContainer: "#c4bbd4",
    tertiary: "#ffcfef",
    onTertiary: "#69415f",
    tertiaryContainer: "#f4bfe3",
    onTertiaryContainer: "#5f3956",
    error: "#f97386",
    onError: "#490013",
    errorContainer: "#871c34",
    onErrorContainer: "#ff97a3",
    primaryFixed: "#ded0fe",
    primaryFixedDim: "#d0c3ef",
    onPrimaryFixed: "#3c3256",
    onPrimaryFixedVariant: "#594e74",
    secondaryFixed: "#e8def8",
    secondaryFixedDim: "#dad0ea",
    onSecondaryFixed: "#423c50",
    onSecondaryFixedVariant: "#5f586e",
    tertiaryFixed: "#f4bfe3",
    tertiaryFixedDim: "#e5b2d5",
    onTertiaryFixed: "#4a2642",
    onTertiaryFixedVariant: "#694260",
    surface: "#0f0d12",
    onSurface: "#eae3ef",
    surfaceVariant: "#27242d",
    onSurfaceVariant: "#aea9b4",
    surfaceDim: "#0f0d12",
    surfaceBright: "#2e2b34",
    surfaceContainerLowest: "#000000",
    surfaceContainerLow: "#141218",
    surfaceContainer: "#1b181f",
    surfaceContainerHigh: "#211e26",
    surfaceContainerHighest: "#27242d",
    background: "#0f0d12",
    onBackground: "#eae3ef",
    outline: "#78737e",
    outlineVariant: "#4a4650",
    inverseSurface: "#fdf7fe",
    inverseOnSurface: "#575459",
    inversePrimary: "#645980",
    surfaceTint: "#cdc0ec",
    shadow: "#000000",
    scrim: "#000000",
    success: "#61dcb0",
    onSuccess: "#003828",
    successContainer: "#00513c",
    onSuccessContainer: "#7ff9cb",
    avatar1: "#6750a4",
    avatar2: "#00696c",
    avatar3: "#b72122",
    avatar4: "#3f56ba",
    avatar5: "#ad1a81",
    avatar6: "#006e2e",
    avatar7: "#795553",
    avatar8: "#4c6171",
    onAvatar: "#ffffff",
  },
  light: {
    primary: "#655789",
    onPrimary: "#fdf7ff",
    primaryContainer: "#d4c3fd",
    onPrimaryContainer: "#493c6c",
    secondary: "#625c71",
    onSecondary: "#fdf7ff",
    secondaryContainer: "#e8def8",
    onSecondaryContainer: "#554f63",
    tertiary: "#7b5270",
    onTertiary: "#fff7f9",
    tertiaryContainer: "#f4bfe3",
    onTertiaryContainer: "#5f3956",
    error: "#a8364b",
    onError: "#fff7f7",
    errorContainer: "#f97386",
    onErrorContainer: "#6e0523",
    primaryFixed: "#d4c3fd",
    primaryFixedDim: "#c6b6ee",
    onPrimaryFixed: "#352857",
    onPrimaryFixedVariant: "#524576",
    secondaryFixed: "#e8def8",
    secondaryFixedDim: "#dad0ea",
    onSecondaryFixed: "#423c50",
    onSecondaryFixedVariant: "#5f586e",
    tertiaryFixed: "#f4bfe3",
    tertiaryFixedDim: "#e5b2d5",
    onTertiaryFixed: "#4a2642",
    onTertiaryFixedVariant: "#694260",
    surface: "#fdf7fe",
    onSurface: "#34313a",
    surfaceVariant: "#e7e0ec",
    onSurfaceVariant: "#615d68",
    surfaceDim: "#ded8e4",
    surfaceBright: "#fdf7fe",
    surfaceContainerLowest: "#ffffff",
    surfaceContainerLow: "#f8f1fa",
    surfaceContainer: "#f2ecf5",
    surfaceContainerHigh: "#ece6f0",
    surfaceContainerHighest: "#e7e0ec",
    background: "#fdf7fe",
    onBackground: "#34313a",
    outline: "#7d7983",
    outlineVariant: "#b5b0bb",
    inverseSurface: "#0f0d12",
    inverseOnSurface: "#a09ba1",
    inversePrimary: "#d4c3fd",
    surfaceTint: "#655789",
    shadow: "#000000",
    scrim: "#000000",
    success: "#006c50",
    onSuccess: "#ffffff",
    successContainer: "#7ff9cb",
    onSuccessContainer: "#00513c",
    avatar1: "#6750a4",
    avatar2: "#00696c",
    avatar3: "#b72122",
    avatar4: "#3f56ba",
    avatar5: "#ad1a81",
    avatar6: "#006e2e",
    avatar7: "#795553",
    avatar8: "#4c6171",
    onAvatar: "#ffffff",
  },
} as const satisfies Record<"dark" | "light", Record<string, string>>;
