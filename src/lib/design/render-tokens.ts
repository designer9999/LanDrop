/**
 * Turns the token tables into `tokens.css`. Pure: the same tables always give
 * the same text, which `tokens.test.ts` compares with the committed file.
 *
 * Relative imports carry their `.ts` extension so Node can run the writer
 * (`write-tokens.ts`) without a build step.
 */
import {
  appDistance,
  appMotion,
  appValues,
  componentTokens,
  defaultSchemeColors,
  duration,
  easing,
  elevation,
  focusIndicator,
  fullCornerPx,
  layer,
  monoTypeface,
  motionScheme,
  shadow,
  shapeCorner,
  space,
  specValues,
  springs,
  stateLayerOpacity,
  systemFontFallback,
  transitionPairs,
  typeface,
  typefaceWeight,
  typescale,
  type CubicBezier,
  type SpringSpeed,
  type TokenValue,
  type TypeStyle,
} from "./tokens.ts";
import { colorCustomProperty } from "../theme/color-roles.ts";

/** `md.sys.shape.corner.small` → `--md-sys-shape-corner-small`. */
export function customPropertyName(tokenName: string): string {
  return `--${tokenName.replaceAll(".", "-")}`;
}

function cubicBezier(curve: CubicBezier): string {
  return `cubic-bezier(${curve.join(", ")})`;
}

function px(value: number): string {
  return `${value}px`;
}

function tokenValue(value: TokenValue): string {
  if (typeof value === "number") return String(value);
  if ("dp" in value) return px(value.dp);
  if ("ms" in value) return `${value.ms}ms`;
  return `var(${customPropertyName(value.ref)})`;
}

function fontFamily(families: readonly string[]): string {
  return families.map((name) => (/^[a-z-]+$/.test(name) ? name : `"${name}"`)).join(", ");
}

type Declaration = readonly [property: string, value: string];

function block(selector: string, sections: readonly (readonly [string, Declaration[]])[]): string {
  const lines: string[] = [`${selector} {`];
  sections.forEach(([comment, declarations], index) => {
    if (index > 0) lines.push("");
    lines.push(`  /* ${comment} */`);
    for (const [property, value] of declarations) lines.push(`  ${property}: ${value};`);
  });
  lines.push("}");
  return lines.join("\n");
}

const SPEEDS: readonly SpringSpeed[] = ["fast", "default", "slow"];

function springDeclarations(): Declaration[] {
  const declarations: Declaration[] = [];
  for (const speed of SPEEDS) {
    for (const kind of ["spatial", "effects"] as const) {
      const spring = springs[speed][kind];
      const name = `--md-sys-motion-spring-${speed}-${kind}`;
      declarations.push(
        [name, cubicBezier(spring.curve)],
        [`${name}-duration`, `${spring.durationMs}ms`],
        [`${name}-damping`, String(spring.damping)],
        [`${name}-stiffness`, String(spring.stiffness)],
      );
    }
  }
  return declarations;
}

function typeStyleDeclarations(prefix: string, style: TypeStyle): Declaration[] {
  return [
    [`${prefix}-font`, `var(--md-ref-typeface-${style.font})`],
    [`${prefix}-size`, px(style.size)],
    [`${prefix}-line-height`, px(style.lineHeight)],
    [`${prefix}-weight`, `var(--md-ref-typeface-weight-${style.weight})`],
    [`${prefix}-tracking`, px(style.tracking)],
    // The composite token, in the order of the CSS `font` shorthand.
    [
      prefix,
      `var(${prefix}-weight) var(${prefix}-size) / var(${prefix}-line-height) var(${prefix}-font)`,
    ],
  ];
}

function typescaleDeclarations(): Declaration[] {
  const declarations: Declaration[] = [];
  for (const [name, style] of Object.entries(typescale.baseline)) {
    declarations.push(...typeStyleDeclarations(`--md-sys-typescale-${name}`, style));
  }
  for (const [name, style] of Object.entries(typescale.emphasized)) {
    declarations.push(...typeStyleDeclarations(`--md-sys-typescale-emphasized-${name}`, style));
  }
  return declarations;
}

function pair(durationToken: string, easingToken: string): string {
  return `var(${durationToken}) var(${easingToken})`;
}

function motionCompositeDeclarations(): Declaration[] {
  const declarations: Declaration[] = [];
  for (const speed of SPEEDS) {
    for (const kind of ["spatial", "effects"] as const) {
      const name = `--md-sys-motion-spring-${speed}-${kind}`;
      declarations.push([`--app-motion-spring-${speed}-${kind}`, pair(`${name}-duration`, name)]);
    }
  }
  for (const [name, value] of Object.entries({ ...transitionPairs, ...appMotion })) {
    const motion = pair(
      `--md-sys-motion-duration-${value.duration}`,
      `--md-sys-motion-easing-${value.easing}`,
    );
    // The second time in an `animation` is its delay; a negative one starts it part of the way in.
    const headStart =
      "headStart" in value ? ` calc(-1 * var(--md-sys-motion-duration-${value.headStart}))` : "";
    declarations.push([`--app-motion-${name}`, motion + headStart]);
  }
  return declarations;
}

function shadowDeclarations(): Declaration[] {
  return Object.entries(shadow).map(([level, layers]) => [
    `--app-shadow-${level}`,
    layers.length === 0
      ? // A shadow of nothing rather than `none`, which is invalid inside the
        // comma-separated list Tailwind builds around it.
        "0 0 0 0 transparent"
      : layers
          .map(
            ({ y, blur, spread, opacity }) =>
              `0 ${px(y)} ${px(blur)} ${px(spread)} color-mix(in srgb, var(--md-sys-color-shadow) ${Math.round(opacity * 100)}%, transparent)`,
          )
          .join(", "),
  ]);
}

function colorDeclarations(colors: Record<string, string>): Declaration[] {
  return Object.entries(colors).map(([role, value]) => [colorCustomProperty(role), value]);
}

function reducedMotionDeclarations(): Declaration[] {
  const declarations: Declaration[] = [];
  for (const speed of SPEEDS) {
    const effects = springs[speed].effects;
    const name = `--md-sys-motion-spring-${speed}-spatial`;
    declarations.push(
      [name, cubicBezier(effects.curve)],
      [`${name}-duration`, `${effects.durationMs}ms`],
    );
  }
  for (const name of Object.keys(appDistance)) declarations.push([`--app-distance-${name}`, "0px"]);
  return declarations;
}

const HEADER = `/*
 * GENERATED FILE. Do not edit: change src/lib/design/tokens.ts and run
 *   node src/lib/design/write-tokens.ts
 * A test (tokens.test.ts) fails when this file and the generator disagree.
 *
 * --md-sys-*, --md-ref-*, --md-comp-*  tokens named in the Material 3 documentation
 * --md-spec-*                          documented values that have no token name
 * --app-*                              app-level tokens
 */`;

export function renderTokensCss(): string {
  const root = block(":root", [
    [
      `Motion: springs of the ${motionScheme} scheme, as cubic-bezier curves with their durations`,
      springDeclarations(),
    ],
    [
      "Motion: easing",
      Object.entries(easing).map(([name, curve]) => [
        `--md-sys-motion-easing-${name}`,
        cubicBezier(curve),
      ]),
    ],
    [
      "Motion: duration",
      Object.entries(duration).map(([name, value]) => [
        `--md-sys-motion-duration-${name}`,
        `${value}ms`,
      ]),
    ],
    [
      "Shape: corner radius scale",
      Object.entries(shapeCorner).map(([name, value]) => [
        `--md-sys-shape-corner-${name}`,
        px(value === "full" ? fullCornerPx : value),
      ]),
    ],
    [
      "State: layer opacities and the keyboard focus indicator",
      [
        ...Object.entries(stateLayerOpacity).map(([name, value]): Declaration => [
          `--md-sys-state-${name}-state-layer-opacity`,
          String(value),
        ]),
        ...Object.entries(focusIndicator).map(([name, value]): Declaration => [
          `--md-sys-state-focus-indicator-${name}`,
          px(value),
        ]),
      ],
    ],
    [
      "Elevation: levels in dp (shadows are app-level, below)",
      Object.entries(elevation).map(([name, value]) => [`--md-sys-elevation-${name}`, px(value)]),
    ],
    [
      "Typeface",
      [
        ...Object.entries(typeface).map(([role, families]): Declaration => [
          `--md-ref-typeface-${role}`,
          fontFamily([...families, ...systemFontFallback]),
        ]),
        ...Object.entries(typefaceWeight).map(([name, value]): Declaration => [
          `--md-ref-typeface-weight-${name}`,
          String(value),
        ]),
      ],
    ],
    [
      "Type scale: 15 baseline and 15 emphasized styles (variable-font set)",
      typescaleDeclarations(),
    ],
    [
      "Spacing",
      Object.entries(space).map(([name, value]) => [`--md-sys-measurement-${name}`, px(value)]),
    ],
    [
      "Component tokens",
      Object.entries(componentTokens).map(([name, value]) => [
        customPropertyName(name),
        tokenValue(value),
      ]),
    ],
    [
      "Documented values without a token name",
      Object.entries(specValues).map(([name, value]) => [`--md-spec-${name}`, tokenValue(value)]),
    ],
    [
      "App: stacking order",
      Object.entries(layer).map(([name, value]) => [`--app-layer-${name}`, String(value)]),
    ],
    ["App: one shadow per elevation level", shadowDeclarations()],
    [
      "App: duration and easing pairs, for the transition and animation shorthands",
      motionCompositeDeclarations(),
    ],
    [
      "App: distances an entering layer travels",
      Object.entries(appDistance).map(([name, value]) => [`--app-distance-${name}`, px(value)]),
    ],
    [
      "App: everything else",
      [
        ["--app-font-mono", fontFamily([...monoTypeface, "monospace"])],
        ...Object.entries(appValues).map(([name, value]): Declaration => [
          `--app-${name}`,
          tokenValue(value),
        ]),
      ],
    ],
  ]);

  const dark = block(":root", [
    [
      "Colour roles of the default theme (dark), until the theme script writes the user's",
      [["color-scheme", "dark"], ...colorDeclarations(defaultSchemeColors.dark)],
    ],
  ]);
  const light = block(':root[data-theme="light"]', [
    [
      "Colour roles of the default theme (light)",
      [["color-scheme", "light"], ...colorDeclarations(defaultSchemeColors.light)],
    ],
  ]);

  const reduced = block(":root", [
    [
      "Spatial springs lose their overshoot and entering layers fade in place",
      reducedMotionDeclarations(),
    ],
  ])
    .split("\n")
    .map((line) => (line === "" ? line : `  ${line}`))
    .join("\n");

  const sections = [
    HEADER,
    root,
    dark,
    light,
    `@media (prefers-reduced-motion: reduce) {\n${reduced}\n}`,
  ];
  return `${sections.join("\n\n")}\n`;
}
