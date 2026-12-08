import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findViolations, stripComments } from "./token-usage";

const SRC = fileURLToPath(new URL("../../", import.meta.url));

/** The generated token file is the one place raw values belong. */
const GENERATED = "lib/design/tokens.css";

/**
 * Files not yet migrated to the design system, as paths under src/ (a
 * trailing slash covers a folder). Their violations are tolerated; everything
 * else must have none.
 *
 * The feature migration shrinks this list: replace a folder by the files in
 * it that still have violations, delete each entry when its last violation is
 * gone, and finish with the list empty. An entry that no longer covers a
 * violation fails the suite, so the list cannot go stale.
 */
const NOT_YET_MIGRATED: readonly string[] = ["App.svelte", "app/", "features/"];

function rules(source: string): string[] {
  return findViolations(source).map((violation) => violation.rule);
}

describe("findViolations", () => {
  it("accepts values that come from tokens", () => {
    const source = `
      <button class="type-label-large rounded-full bg-primary spring-fast-effects layer-menu">
      <style>
        .a {
          transition: opacity var(--app-motion-spring-fast-effects);
          animation: rise var(--app-motion-emphasized-decelerate) both;
          transition-timing-function: var(--md-sys-motion-easing-linear);
          border-radius: var(--md-sys-shape-corner-medium);
          border-start-start-radius: calc(var(--_height) / 2);
          font: var(--md-sys-typescale-body-large);
          letter-spacing: var(--md-sys-typescale-body-large-tracking);
          color: var(--md-sys-color-on-surface);
          background-color: transparent;
          box-shadow: var(--app-shadow-level2);
          z-index: var(--app-layer-overlay);
          inline-size: calc(100% - 2 * var(--md-sys-measurement-space200));
          background: color-mix(in srgb, var(--md-sys-color-scrim) 32%, transparent);
        }
      </style>`;
    expect(findViolations(source)).toEqual([]);
  });

  it("flags raw durations and easings, in styles and in classes", () => {
    expect(rules("transition: opacity 150ms ease-out;")).toEqual(["raw duration", "raw easing"]);
    expect(rules("animation: spin 1.2s linear infinite;")).toEqual(["raw duration", "raw easing"]);
    expect(rules("transition: all .3s cubic-bezier(0.2, 0, 0, 1);")).toEqual([
      "raw duration",
      "raw easing",
    ]);
    expect(rules('<div class="transition duration-200 ease-in-out">')).toEqual([
      "raw easing",
      "raw duration",
    ]);
  });

  it("does not mistake token names or gradients for easings", () => {
    expect(rules("transition-timing-function: var(--md-sys-motion-easing-linear);")).toEqual([]);
    expect(rules("background: linear-gradient(var(--a), var(--b));")).toEqual([]);
    expect(rules('<div class="easing-emphasized-decelerate">')).toEqual([]);
    expect(rules("block-size: var(--md-comp-progress-indicator-linear-height);")).toEqual([]);
  });

  it("flags raw type values", () => {
    expect(rules("font-size: 12px;")).toEqual(["raw font size"]);
    expect(rules("font-size: 0.875rem;")).toEqual(["raw font size"]);
    expect(rules("font-weight: 600;")).toEqual(["raw font weight"]);
    expect(rules("font-weight: bold;")).toEqual(["raw font weight"]);
    expect(rules("letter-spacing: 0.1px;")).toEqual(["raw letter spacing"]);
    expect(rules('<span class="text-[10px] tracking-[0.1px]">')).toEqual(["arbitrary value"]);
  });

  it("flags raw corner radii but not ones computed from tokens", () => {
    expect(rules("border-radius: 8px;")).toEqual(["raw corner radius"]);
    expect(rules("border-radius: 50%;")).toEqual(["raw corner radius"]);
    expect(rules("border-radius: 0 28px 28px 0;")).toEqual(["raw corner radius"]);
    expect(rules("border-top-left-radius: 4px;")).toEqual(["raw corner radius"]);
    expect(rules("border-radius: inherit;")).toEqual([]);
    expect(rules('<div class="rounded-[6px]">')).toEqual(["arbitrary value"]);
  });

  it("flags raw colours", () => {
    expect(rules("background: #2e9e5b;")).toEqual(["raw colour"]);
    expect(rules("color: #fff;")).toEqual(["raw colour"]);
    expect(rules("background: rgba(0, 0, 0, 0.4);")).toEqual(["raw colour"]);
    expect(rules("color: white;")).toEqual(["raw colour"]);
    expect(rules("border: 1px solid black;")).toEqual(["raw colour"]);
    expect(rules('<a href="#lists">{#if open}{#each items as item}')).toEqual([]);
    expect(rules("color: currentColor; background: transparent;")).toEqual([]);
  });

  it("flags literal stacking and shadows", () => {
    expect(rules("z-index: 1000;")).toEqual(["literal z-index"]);
    expect(rules('<div class="fixed z-50">')).toEqual(["literal z-index"]);
    expect(rules("box-shadow: 0 2px 8px var(--md-sys-color-shadow);")).toEqual(["raw shadow"]);
    expect(rules("box-shadow: none;")).toEqual([]);
  });

  it("flags classes from the scales the theme has cleared", () => {
    expect(rules('<p class="text-lg rounded-2xl shadow-md">')).toEqual(["off-scale class"]);
    expect(rules('<p class="md:flex">')).toEqual(["off-scale class"]);
    expect(rules('<p class="animate-spin tracking-wide">')).toEqual(["off-scale class"]);
    expect(rules('<p class="type-title-large rounded-extra-large shadow-level2">')).toEqual([]);
    expect(rules('<p class="medium:flex expanded:grid font-medium">')).toEqual([]);
  });

  it("ignores comments, and keeps line numbers", () => {
    const source = "/* was 300ms ease */\n<!-- #fff -->\n// z-index: 5\ncolor: red;";
    expect(findViolations(source)).toEqual([{ line: 4, rule: "raw colour", text: "color: red;" }]);
    expect(stripComments("a /* b */ c").length).toBe(11);
  });

  it("leaves a URL's slashes alone", () => {
    expect(stripComments('href="https://example.com/a"')).toBe('href="https://example.com/a"');
  });
});

describe("the source tree", () => {
  const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => /\.(svelte|css)$/.test(file) && file !== GENERATED)
    .sort();

  const violationsByFile = new Map<string, string[]>();
  for (const file of files) {
    const found = findViolations(readFileSync(join(SRC, file), "utf8"));
    if (found.length > 0) {
      violationsByFile.set(
        file,
        found.map(({ line, rule, text }) => `src/${file}:${line}  [${rule}]  ${text}`),
      );
    }
  }
  const covers = (entry: string, file: string) =>
    entry.endsWith("/") ? file.startsWith(entry) : file === entry;
  const tolerated = (file: string) => NOT_YET_MIGRATED.some((entry) => covers(entry, file));

  it("scans the components and stylesheets", () => {
    expect(files).toContain("app.css");
    expect(files).toContain("lib/ui/Button.svelte");
    expect(files).not.toContain(GENERATED);
  });

  it("takes every value from a token, outside the files not yet migrated", () => {
    const offending = [...violationsByFile]
      .filter(([file]) => !tolerated(file))
      .flatMap(([, lines]) => lines);
    expect(offending, offending.join("\n")).toEqual([]);
  });

  it("lists no file as unmigrated that has nothing left to migrate", () => {
    const stale = NOT_YET_MIGRATED.filter(
      (entry) => ![...violationsByFile.keys()].some((file) => covers(entry, file)),
    );
    expect(stale, `remove from NOT_YET_MIGRATED: ${stale.join(", ")}`).toEqual([]);
  });
});
