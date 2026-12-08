/**
 * app.css is written by hand, so the parts of it that repeat the token
 * tables are checked here: one type utility per style, one motion utility
 * per spring and pair, and breakpoints equal to the window size classes.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { colorCustomProperty, THEME_COLOR_ROLES, toKebab } from "../theme/color-roles";
import { stripComments } from "./token-usage";
import {
  duration,
  elevation,
  shapeCorner,
  springs,
  transitionPairs,
  typescale,
  windowSizeClass,
} from "./tokens";

const css = readFileSync(fileURLToPath(new URL("../../app.css", import.meta.url)), "utf8").replace(
  /\r\n/g,
  "\n",
);
const tokensCss = readFileSync(fileURLToPath(new URL("./tokens.css", import.meta.url)), "utf8");

/** The body of `@utility name { … }`, or undefined. */
function utility(name: string): string | undefined {
  const match = new RegExp(`@utility ${name} \\{([^}]*)\\}`).exec(css);
  return match?.[1].replace(/\s+/g, " ").trim();
}

/** The part of the stylesheet before the deprecated aliases. */
const current = css.slice(0, css.indexOf("5. DEPRECATED", css.indexOf("@import")));

describe("app.css", () => {
  it("has a type utility for each of the 30 styles", () => {
    for (const style of Object.keys(typescale.baseline)) {
      expect(utility(`type-${style}`), style).toBe(
        `font: var(--md-sys-typescale-${style}); letter-spacing: var(--md-sys-typescale-${style}-tracking);`,
      );
      expect(utility(`type-${style}-emphasized`), `${style} emphasized`).toBe(
        `font: var(--md-sys-typescale-emphasized-${style}); letter-spacing: var(--md-sys-typescale-emphasized-${style}-tracking);`,
      );
    }
  });

  it("has a utility for each spring that pairs its own curve and duration", () => {
    for (const [speed, kinds] of Object.entries(springs)) {
      for (const kind of Object.keys(kinds)) {
        const token = `--md-sys-motion-spring-${speed}-${kind}`;
        expect(utility(`spring-${speed}-${kind}`), `${speed} ${kind}`).toBe(
          `transition-duration: var(${token}-duration); transition-timing-function: var(${token});`,
        );
      }
    }
  });

  it("has a utility for each easing with the duration the documentation pairs it with", () => {
    for (const [name, pair] of Object.entries(transitionPairs)) {
      expect(utility(`easing-${name}`), name).toBe(
        `transition-duration: var(--md-sys-motion-duration-${pair.duration}); transition-timing-function: var(--md-sys-motion-easing-${pair.easing});`,
      );
      expect(duration[pair.duration]).toBeGreaterThan(0);
    }
  });

  it("sets its breakpoints at the window size classes", () => {
    for (const [name, min] of Object.entries(windowSizeClass)) {
      if (min === 0) continue;
      expect(css).toContain(`--breakpoint-${name}: ${min}px;`);
    }
    expect(css.match(/--breakpoint-[\w-]+:/g)).toHaveLength(
      Object.values(windowSizeClass).filter((min) => min > 0).length,
    );
  });

  it("maps every colour role, corner and elevation level into the Tailwind theme", () => {
    for (const role of THEME_COLOR_ROLES) {
      expect(current).toContain(`--color-${toKebab(role)}: var(${colorCustomProperty(role)});`);
    }
    for (const corner of Object.keys(shapeCorner)) {
      expect(current).toContain(`--radius-${corner}: var(--md-sys-shape-corner-${corner});`);
    }
    for (const level of Object.keys(elevation)) {
      expect(current).toContain(`--shadow-${level}: var(--app-shadow-${level});`);
    }
  });

  it("clears the default scales it replaces", () => {
    for (const namespace of [
      "color",
      "radius",
      "shadow",
      "font",
      "font-weight",
      "text",
      "tracking",
      "leading",
      "ease",
      "animate",
      "breakpoint",
    ]) {
      expect(current).toContain(`--${namespace}-*: initial;`);
    }
  });

  it("refers only to tokens that exist", () => {
    const declared = new Set([...tokensCss.matchAll(/^\s*(--[\w-]+):/gm)].map((match) => match[1]));
    const missing = [...stripComments(css).matchAll(/var\((--(?:md|app)-[\w-]+)/g)]
      .map((match) => match[1])
      // Set at run time by the theme or by a component, not by the token file.
      .filter(
        (name) =>
          !declared.has(name) && !["--app-icon-grade", "--app-backdrop-opacity"].includes(name),
      );
    expect([...new Set(missing)]).toEqual([]);
  });

  it("keeps every name the features still use, as an alias of a token", () => {
    const deprecated = css.slice(css.indexOf("5. DEPRECATED", css.indexOf("@import")));
    for (const name of [
      "--md-spring-fast-spatial",
      "--md-spring-fast-spatial-dur",
      "--md-spring-default-effects-dur",
      "--md-easing-emphasized-decel",
      "--md-dur-medium2",
      "--md-state-disabled-content",
      "--radius-xl",
      "--shadow-level3",
      "--font-mono",
      "--color-surface",
      "--text-sm",
      "--leading-relaxed",
    ]) {
      expect(deprecated, name).toMatch(new RegExp(`${name}: (?:var|calc)\\(`));
    }
  });
});
