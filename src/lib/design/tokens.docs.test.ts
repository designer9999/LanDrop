/**
 * Checks tokens.ts against the Material 3 documentation itself.
 *
 * The offline copy of m3.material.io is the owner's source of truth and lives
 * outside the repository. Where it is present (its folder, or the folder named
 * by M3_DOCS_DIR) every Material value in tokens.ts is compared with the page
 * it was read from; elsewhere the suite is skipped.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { LOADING_SHAPES } from "../ui/loading-shapes";
import {
  componentTokens,
  duration,
  easing,
  elevation,
  focusIndicator,
  motionSchemes,
  shapeCorner,
  snackbarAutoDismissMs,
  space,
  specValues,
  stateLayerOpacity,
  transitionPairs,
  typeface,
  typefaceWeight,
  typescale,
  windowSizeClass,
  type SpecValueName,
  type Spring,
  type TokenValue,
} from "./tokens";

const DOCS_DIR = process.env.M3_DOCS_DIR ?? "C:/Users/konoba/Downloads/M3-Design";
const available = existsSync(join(DOCS_DIR, "README.txt"));

const pages = new Map<string, string>();
/** Every value the documentation lists for a token, across all pages. */
const tokens = new Map<string, Set<string>>();

if (available) {
  const files = readdirSync(DOCS_DIR, { recursive: true, encoding: "utf8" }).filter((file) =>
    file.endsWith(".txt"),
  );
  for (const file of files) {
    const text = readFileSync(join(DOCS_DIR, file), "utf8").replace(/\r\n/g, "\n");
    pages.set(file.replaceAll("\\", "/"), text);
    let current: Set<string> | undefined;
    for (const line of text.split("\n")) {
      const token = /^- (md\.[\w.-]+)\s/.exec(line);
      if (token) {
        current = tokens.get(token[1]) ?? new Set();
        tokens.set(token[1], current);
      } else if (current && line.startsWith("    • ")) {
        current.add(line.slice(6).trim());
      } else if (!line.startsWith("    ")) {
        current = undefined;
      }
    }
  }
}

/** The documentation's values for a token, with "Context: " labels removed. */
function documented(name: string): string[] {
  const values = tokens.get(name);
  expect(values, `${name} is not a token in the documentation`).toBeDefined();
  return [...values!];
}

/** How the documentation writes a zero length. */
const ZERO_DIPS = '{"unit":"DIPS"}';

function expected(value: TokenValue): string[] {
  if (typeof value === "number") return [String(value), `{"opacity":${value}}`];
  if ("dp" in value) return value.dp === 0 ? [ZERO_DIPS, "0dp"] : [`${value.dp}dp`];
  if ("ms" in value) return [`${value.ms}ms`];
  return [`→ ${value.ref}`];
}

function expectToken(name: string, value: TokenValue): void {
  const found = documented(name);
  const wanted = expected(value);
  expect(
    found.some((entry) => wanted.includes(entry)),
    `${name}: tokens.ts has ${wanted[0]}, the documentation has ${found.join(" | ")}`,
  ).toBe(true);
}

function page(file: string): string {
  const text = pages.get(file);
  expect(text, `${file} is missing from the documentation copy`).toBeDefined();
  return text!;
}

/** Every spring of both schemes, with the scheme's name as the documentation prints it. */
function everySpring(): { label: string; speed: string; kind: string; spring: Spring }[] {
  const schemes: Record<string, Record<string, Record<string, Spring>>> = motionSchemes;
  return Object.entries(schemes).flatMap(([scheme, speeds]) =>
    Object.entries(speeds).flatMap(([speed, kinds]) =>
      Object.entries(kinds).map(([kind, spring]) => ({
        label: scheme === "expressive" ? "Expressive" : "Standard",
        speed,
        kind,
        spring,
      })),
    ),
  );
}

/** `{"x0":0.2,"y1":1}` → [0.2, 0, 0, 1]: the documentation omits zero control points. */
function bezierFromJson(entry: string): number[] {
  const json = JSON.parse(entry.slice(entry.indexOf("{"))) as Record<string, number>;
  return [json.x0 ?? 0, json.y0 ?? 0, json.x1 ?? 0, json.y1 ?? 0];
}

describe.skipIf(!available)("tokens.ts against the Material 3 documentation", () => {
  it("has every spring's damping and stiffness, for both schemes", () => {
    for (const { label, speed, kind, spring } of everySpring()) {
      const base = `md.sys.motion.spring.${speed}.${kind}`;
      expect(documented(`${base}.damping`)).toContain(`${label}: ${spring.damping}`);
      expect(documented(`${base}.stiffness`)).toContain(`${label}: ${spring.stiffness}`);
    }
  });

  it("has the web curve and duration of every spring", () => {
    const overview = page("Styles/Motion/Overview.txt");
    for (const { label, speed, kind, spring } of everySpring()) {
      const row = new RegExp(
        `\\| ${label} ${speed} ${kind} \\| ([\\d., ]+)\\. Duration =\\s+(\\d+)ms \\|`,
      ).exec(overview);
      expect(row, `${label} ${speed} ${kind} is not in the conversion table`).not.toBeNull();
      expect(row![1].split(",").map(Number)).toEqual([...spring.curve]);
      expect(Number(row![2])).toBe(spring.durationMs);
    }
  });

  it("has every easing curve", () => {
    for (const [name, curve] of Object.entries(easing)) {
      const entries = documented(`md.sys.motion.easing.${name.replace("-", ".")}`);
      const json = entries.find((entry) => entry.includes("cubicBezier"));
      expect(json, `${name} has no cubic-bezier in the documentation`).toBeDefined();
      expect(bezierFromJson(json!)).toEqual([...curve]);
    }
    // On the web, emphasized is the standard curve.
    expect(documented("md.sys.motion.easing.emphasized")).toContain(
      "Web: → md.sys.motion.easing.standard",
    );
    expect(easing.emphasized).toEqual(easing.standard);
  });

  it("has every duration", () => {
    for (const [name, value] of Object.entries(duration)) {
      expect(documented(`md.sys.motion.duration.${name}`)).toContain(`${value}ms`);
    }
  });

  it("has the suggested easing and duration pairs", () => {
    const text = page("Styles/Motion/Easing-And-Duration.txt");
    for (const [name, pair] of Object.entries(transitionPairs)) {
      const label = name.replace("-", " ").replace(/^./, (letter) => letter.toUpperCase());
      expect(text).toMatch(new RegExp(`\\| ${label} \\| ${duration[pair.duration]}ms \\|`));
    }
  });

  it("has the corner radius scale", () => {
    for (const [name, value] of Object.entries(shapeCorner)) {
      if (value === "full") {
        expect(documented("md.sys.shape.corner.full")).toContain(
          'shape: {"family":"SHAPE_FAMILY_CIRCULAR"}',
        );
      } else {
        expectToken(`md.sys.shape.corner-value.${name}`, { dp: value });
      }
    }
  });

  it("has the state layer opacities and the focus indicator", () => {
    const names = { hover: "hover", focus: "focus", pressed: "pressed", dragged: "dragged" };
    for (const [key, state] of Object.entries(names)) {
      expectToken(
        `md.sys.state.${state}.state-layer-opacity`,
        stateLayerOpacity[key as keyof typeof names],
      );
    }
    expectToken("md.sys.state.disabled.state-layer-opacity", stateLayerOpacity.disabled);
    for (const [name, value] of Object.entries(focusIndicator)) {
      expectToken(`md.sys.state.focus-indicator.${name}`, { dp: value });
    }
  });

  it("has the elevation levels and the spacing scale", () => {
    for (const [name, value] of Object.entries(elevation)) {
      expectToken(`md.sys.elevation.${name}`, { dp: value });
    }
    for (const [name, value] of Object.entries(space)) {
      expectToken(`md.sys.measurement.${name}`, { dp: value });
    }
  });

  it("has the variable-font type scale, baseline and emphasized", () => {
    for (const [set, styles] of Object.entries(typescale)) {
      const prefix =
        set === "baseline" ? "md.sys.typescale.variable" : "md.sys.typescale.variable.emphasized";
      for (const [name, style] of Object.entries(styles)) {
        const base = `${prefix}.${name}`;
        expect(documented(`${base}.size`), base).toContain(`${style.size}pt`);
        expect(documented(`${base}.line-height`), base).toContain(`${style.lineHeight}pt`);
        expect(documented(`${base}.tracking`), base).toContain(
          style.tracking === 0 ? '{"unit":"POINTS"}' : `${style.tracking}pt`,
        );
        expect(documented(`${base}.weight`), base).toContain(
          `→ md.ref.typeface.weight-${style.weight}`,
        );
        expect(documented(`${base}.font`), base).toContain(
          `→ md.ref.typeface.variable.${style.font}`,
        );
      }
    }
    for (const [name, value] of Object.entries(typefaceWeight)) {
      expect(documented(`md.ref.typeface.weight-${name}`)).toContain(String(value));
    }
    for (const role of Object.keys(typeface)) {
      expect(documented(`md.ref.typeface.variable.${role}`)).toContain("3P: Roboto Flex");
    }
  });

  it("has the window size classes", () => {
    const text = page("Foundations/Layout/Breakpoints.txt");
    const { medium, expanded, large } = windowSizeClass;
    expect(text).toContain(`| Compact | Under ${medium}dp |`);
    expect(text).toContain(`| Medium | ${medium}–${expanded - 1}dp |`);
    expect(text).toContain(`| Expanded | ${expanded}–${large - 1}dp |`);
    expect(text).toContain(`| Large | ${large}–${windowSizeClass["extra-large"] - 1}dp |`);
    expect(text).toContain(`| Extra-large | ${windowSizeClass["extra-large"]}dp+ |`);
  });

  it("has every component token", () => {
    for (const [name, value] of Object.entries(componentTokens)) expectToken(name, value);
  });

  it("quotes each value that has no token name from the page that states it", () => {
    /** Where each value is stated: the page, and the sentence or table row built from the value. */
    const quotes: Record<SpecValueName, [file: string, quote: (n: number) => string]> = {
      "scrim-opacity": [
        "Styles/Elevation.txt",
        (n) => `scrim color role at an opacity of ${Math.round(n * 100)}%`,
      ],
      "target-size": [
        "Components/Icon-Buttons.txt",
        (n) => `must have a target size of ${n}x${n}dp or larger`,
      ],
      "dialog-container-min-width": ["Components/Dialogs.txt", (n) => `| Minimum width | ${n}dp |`],
      "dialog-container-max-width": ["Components/Dialogs.txt", (n) => `| Maximum width | ${n}dp |`],
      "dialog-padding": [
        "Components/Dialogs.txt",
        (n) => `| Top/Left/right/bottom padding | ${n}dp |`,
      ],
      "dialog-padding-between-buttons": [
        "Components/Dialogs.txt",
        (n) => `| Padding between buttons | ${n}dp |`,
      ],
      "dialog-padding-between-title-and-body": [
        "Components/Dialogs.txt",
        (n) => `| Padding between title and body | ${n}dp |`,
      ],
      "dialog-padding-between-icon-and-title": [
        "Components/Dialogs.txt",
        (n) => `| Padding between icon and title | ${n}dp |`,
      ],
      "dialog-padding-between-body-and-actions": [
        "Components/Dialogs.txt",
        (n) => `| Padding between body and actions | ${n}dp |`,
      ],
      "text-field-padding": [
        "Components/Text-Fields.txt",
        (n) => `| Left/right padding without icons | ${n}dp |`,
      ],
      "text-field-padding-with-icons": [
        "Components/Text-Fields.txt",
        (n) => `| Left/right padding with icons | ${n}dp |`,
      ],
      "text-field-padding-between-icon-and-text": [
        "Components/Text-Fields.txt",
        (n) => `| Padding between icons and text | ${n}dp |`,
      ],
      "text-field-supporting-text-top-padding": [
        "Components/Text-Fields.txt",
        (n) => `| Supporting text and character counter top padding | ${n}dp |`,
      ],
      "text-field-populated-label-padding": [
        "Components/Text-Fields.txt",
        (n) => `| Left/right padding populated label text | ${n}dp |`,
      ],
      "menu-container-min-width": [
        "Components/Menus.txt",
        (n) => `| Container width | ${n}dp min, `,
      ],
      "menu-container-max-width": ["Components/Menus.txt", (n) => `dp min, ${n}dp max |`],
      "menu-divider-vertical-padding": [
        "Components/Menus.txt",
        (n) => `| Divider top/bottom padding | ${n}dp |`,
      ],
      "card-padding": ["Components/Cards.txt", (n) => `| Left/right padding | ${n}dp |`],
      "card-padding-between-cards": [
        "Components/Cards.txt",
        (n) => `| Padding between cards | ${n}dp max |`,
      ],
      "badge-large-max-width": [
        "Components/Badges.txt",
        (n) => `| Large badge max character count size (HxW) | 16x${n}dp |`,
      ],
      "badge-large-padding": [
        "Components/Badges.txt",
        (n) => `| Large badge padding between badge and text container | ${n}dp |`,
      ],
      "badge-small-offset": [
        "Components/Badges.txt",
        (n) =>
          `| Small badge: distance from top trailing icon corner to bottom leading badge corner (HxW) | ${n}x${n}dp |`,
      ],
      "badge-large-offset-block": [
        "Components/Badges.txt",
        (n) =>
          `| Large badge: distance from top trailing icon corner to bottom leading badge corner (HxW) | ${n}x`,
      ],
      "badge-large-offset-inline": [
        "Components/Badges.txt",
        (n) => `bottom leading badge corner (HxW) | 14x${n}dp |`,
      ],
      "loading-indicator-size-min": [
        "Components/Loading-Indicator.txt",
        (n) => `Loading indicators can range in size from ${n}–`,
      ],
      "loading-indicator-size-max": [
        "Components/Loading-Indicator.txt",
        (n) => `can range in size from 24–${n}dp`,
      ],
      "plain-tooltip-container-height": [
        "Components/Tooltips.txt",
        (n) => `| Container height | ${n}dp |`,
      ],
      "plain-tooltip-padding": ["Components/Tooltips.txt", (n) => `| Padding | ${n}dp |`],
      "plain-tooltip-linger": [
        "Components/Tooltips.txt",
        (n) => `disappear ${n / 1000} seconds after navigating away from the target region`,
      ],
      "divider-inset": ["Components/Divider.txt", (n) => `| Divider inset left margin | ${n}dp |`],
      "list-item-outer-corner": [
        "Components/Lists.txt",
        (n) => `Unselected corner radius: 4dp inner, ${n}dp outer`,
      ],
      "side-sheet-max-width": ["Components/Side-Sheets.txt", (n) => `| Max-width | ${n}dp |`],
      "layout-margin-compact": [
        "Foundations/Layout/Breakpoints.txt",
        (n) => `Margins are ${n}dp from the leading and trailing edge of the window.`,
      ],
      "layout-margin": [
        "Foundations/Layout/Breakpoints.txt",
        (n) => `Large and extra-large layouts have a leading and trailing margin of ${n}dp.`,
      ],
      "layout-pane-spacer": [
        "Foundations/Layout/Breakpoints.txt",
        (n) => `The spacer between panes is ${n}dp.`,
      ],
      "layout-fixed-pane-width": [
        "Foundations/Layout/Breakpoints.txt",
        (n) => `the fixed pane should have a width of ${n}dp by default`,
      ],
      "layout-fixed-pane-width-large": [
        "Foundations/Layout/Breakpoints.txt",
        (n) => `Fixed panes should be ${n}dp in large and extra-large layouts`,
      ],
      "icon-size-min": ["Styles/Icons.txt", (n) => `Supported icon sizes: ${n}dp, 24dp, 40dp, and`],
      "icon-size": ["Styles/Icons.txt", (n) => `Standard icons are displayed as ${n}dp x ${n}dp`],
      "icon-size-max": [
        "Styles/Icons.txt",
        (n) => `Supported icon sizes: 20dp, 24dp, 40dp, and ${n}dp`,
      ],
      "icon-weight": ["Styles/Icons.txt", (n) => `the regular weight (${n})`],
      "icon-grade-on-light": [
        "Styles/Icons.txt",
        (n) => `the default grade for a dark icon on a light background is ${n}`,
      ],
      "icon-grade-on-dark": [
        "Styles/Icons.txt",
        (n) => `${n} for a light icon on a dark background`,
      ],
    };
    expect(Object.keys(quotes).sort()).toEqual(Object.keys(specValues).sort());
    for (const [name, value] of Object.entries(specValues) as [SpecValueName, TokenValue][]) {
      const [file, quote] = quotes[name];
      const amount =
        typeof value === "number"
          ? value
          : "dp" in value
            ? value.dp
            : "ms" in value
              ? value.ms
              : NaN;
      expect(page(file), `${name} (${file})`).toContain(quote(amount));
    }
  });

  it("colours the focus indicator as the component token sets do", () => {
    const colours = [...tokens]
      .filter(([name]) => /\.focus\.indicator(?:\.outline)?\.color$/.test(name))
      .flatMap(([name, values]) => [...values].map((value) => `${name} ${value}`));
    expect(colours.length).toBeGreaterThan(20);
    const others = colours.filter((entry) => !entry.endsWith("→ md.sys.color.secondary"));
    expect(others).toEqual([
      "md.comp.outlined-text-field.error.focus.indicator.outline.color → md.sys.color.error",
    ]);
  });

  it("morphs the loading indicator through as many shapes as the documentation names", () => {
    expect(page("Components/Loading-Indicator.txt")).toContain(
      "composed of seven unique Material 3 shapes",
    );
    expect(LOADING_SHAPES).toHaveLength(7);
  });

  it("takes the snackbar's time on screen from the documented range", () => {
    expect(page("Components/Snackbar.txt")).toContain("can auto-dismiss after 4–10 seconds");
    expect(snackbarAutoDismissMs).toBeGreaterThanOrEqual(4000);
    expect(snackbarAutoDismissMs).toBeLessThanOrEqual(10000);
  });
});
