import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { formatTokensCss } from "./format-tokens";
import { customPropertyName, renderTokensCss } from "./render-tokens";
import {
  appMotion,
  duration,
  easing,
  motionSchemes,
  shapeCorner,
  springs,
  transitionPairs,
  typefaceWeight,
  typescale,
  windowSizeClassOf,
} from "./tokens";

const cssPath = fileURLToPath(new URL("./tokens.css", import.meta.url));

/** Every `--name: value` declared in the first block that declares `name`. */
function declarations(css: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of css.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)) {
    if (!found.has(match[1])) found.set(match[1], match[2].replace(/\s+/g, " ").trim());
  }
  return found;
}

describe("tokens.css", () => {
  it("is exactly what the generator writes", async () => {
    const committed = readFileSync(cssPath, "utf8").replace(/\r\n/g, "\n");
    expect(committed, "tokens.css is stale: run `node src/lib/design/write-tokens.ts`").toBe(
      await formatTokensCss(cssPath),
    );
  });

  it("names each custom property once per block", () => {
    for (const block of renderTokensCss().split(/\n}\n/)) {
      const names = [...block.matchAll(/^\s*(--[\w-]+):/gm)].map((match) => match[1]);
      expect(names.length).toBe(new Set(names).size);
    }
  });

  it("writes tokens under the names the documentation gives them", () => {
    const vars = declarations(renderTokensCss());
    expect(vars.get("--md-sys-motion-spring-fast-spatial")).toBe(
      "cubic-bezier(0.42, 1.67, 0.21, 0.9)",
    );
    expect(vars.get("--md-sys-motion-spring-fast-spatial-duration")).toBe("350ms");
    expect(vars.get("--md-sys-motion-easing-emphasized-decelerate")).toBe(
      "cubic-bezier(0.05, 0.7, 0.1, 1)",
    );
    expect(vars.get("--md-sys-motion-duration-medium4")).toBe("400ms");
    expect(vars.get("--md-sys-shape-corner-large-increased")).toBe("20px");
    expect(vars.get("--md-sys-state-hover-state-layer-opacity")).toBe("0.08");
    expect(vars.get("--md-sys-elevation-level3")).toBe("6px");
    expect(vars.get("--md-sys-typescale-body-large-size")).toBe("16px");
    expect(vars.get("--md-sys-typescale-body-large-line-height")).toBe("24px");
    expect(vars.get("--md-sys-typescale-emphasized-label-large-weight")).toBe(
      "var(--md-ref-typeface-weight-semibold)",
    );
    expect(vars.get("--md-sys-typescale-body-large-tracking")).toBe("0px");
    expect(vars.get("--md-comp-button-filled-disabled-container-opacity")).toBe("0.1");
    expect(vars.get("--md-comp-button-small-leading-space")).toBe(
      "var(--md-sys-measurement-space200)",
    );
  });

  it("resolves every reference to a property it declares", () => {
    const css = renderTokensCss();
    const declared = new Set(declarations(css).keys());
    for (const match of css.matchAll(/var\((--[\w-]+)/g)) {
      expect(declared.has(match[1]), `${match[1]} is referenced but never declared`).toBe(true);
    }
  });

  it("gives every colour role a static fallback in both schemes", () => {
    const css = renderTokensCss();
    const light = css.slice(css.indexOf(':root[data-theme="light"]'));
    const dark = css.slice(
      css.indexOf("color-scheme: dark"),
      css.indexOf(':root[data-theme="light"]'),
    );
    for (const role of ["primary", "on-surface-variant", "primary-fixed-dim", "surface-tint"]) {
      expect(dark).toContain(`--md-sys-color-${role}:`);
      expect(light).toContain(`--md-sys-color-${role}:`);
    }
    expect(dark).toContain("--app-color-success:");
    expect(light).toContain("--app-color-on-success-container:");
  });
});

describe("reduced motion", () => {
  const css = renderTokensCss();
  const reduced = declarations(css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)")));

  it("replaces each spatial spring with a curve that cannot overshoot", () => {
    for (const speed of ["fast", "default", "slow"] as const) {
      const curve = reduced.get(`--md-sys-motion-spring-${speed}-spatial`);
      expect(curve).toBeDefined();
      const [, y1, , y2] = curve!.match(/[\d.]+/g)!.map(Number);
      expect(y1).toBeLessThanOrEqual(1);
      expect(y2).toBeLessThanOrEqual(1);
      expect(reduced.get(`--md-sys-motion-spring-${speed}-spatial-duration`)).toBe(
        `${springs[speed].effects.durationMs}ms`,
      );
    }
  });

  it("leaves the effects springs alone, so fades still run", () => {
    expect(reduced.has("--md-sys-motion-spring-fast-effects")).toBe(false);
    expect(reduced.has("--md-sys-motion-spring-fast-effects-duration")).toBe(false);
  });

  it("stops entering layers from travelling", () => {
    expect(reduced.get("--app-distance-enter-small")).toBe("0px");
    expect(reduced.get("--app-distance-enter-medium")).toBe("0px");
  });
});

describe("token tables", () => {
  it("has 15 baseline type styles and an emphasized twin of each", () => {
    const baseline = Object.keys(typescale.baseline);
    expect(baseline).toHaveLength(15);
    expect(Object.keys(typescale.emphasized)).toEqual(baseline);
  });

  it("makes each emphasized style heavier than its baseline and otherwise identical", () => {
    for (const [name, base] of Object.entries(typescale.baseline)) {
      const emphasized = typescale.emphasized[name as keyof typeof typescale.emphasized];
      expect(typefaceWeight[emphasized.weight]).toBeGreaterThan(typefaceWeight[base.weight]);
      expect({ ...emphasized, weight: base.weight }).toEqual(base);
    }
  });

  it("gives only spatial springs an overshoot", () => {
    for (const scheme of Object.values(motionSchemes)) {
      for (const speed of Object.values(scheme)) {
        expect(Math.max(speed.effects.curve[1], speed.effects.curve[3])).toBeLessThanOrEqual(1);
        expect(speed.effects.damping).toBe(1);
        expect(Math.max(speed.spatial.curve[1], speed.spatial.curve[3])).toBeGreaterThan(1);
        expect(speed.spatial.damping).toBeLessThan(1);
      }
    }
  });

  it("pairs transitions only with easings and durations that exist", () => {
    for (const pair of [...Object.values(transitionPairs), ...Object.values(appMotion)]) {
      expect(easing[pair.easing]).toBeDefined();
      expect(duration[pair.duration]).toBeGreaterThan(0);
    }
  });

  it("orders the corner scale from square to fully rounded", () => {
    const sizes = Object.values(shapeCorner).filter((value) => typeof value === "number");
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
    expect(Object.keys(shapeCorner).at(-1)).toBe("full");
  });

  it("names custom properties by replacing the dots of a token name", () => {
    expect(customPropertyName("md.comp.button.small.container.height")).toBe(
      "--md-comp-button-small-container-height",
    );
  });
});

describe("windowSizeClassOf", () => {
  it("puts a width in the class whose range holds it", () => {
    expect(windowSizeClassOf(0)).toBe("compact");
    expect(windowSizeClassOf(599)).toBe("compact");
    expect(windowSizeClassOf(600)).toBe("medium");
    expect(windowSizeClassOf(839)).toBe("medium");
    expect(windowSizeClassOf(840)).toBe("expanded");
    expect(windowSizeClassOf(1199)).toBe("expanded");
    expect(windowSizeClassOf(1200)).toBe("large");
    expect(windowSizeClassOf(1600)).toBe("extra-large");
  });
});
