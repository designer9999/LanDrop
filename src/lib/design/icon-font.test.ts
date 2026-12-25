import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as hb from "harfbuzzjs";
import { describe, expect, it } from "vitest";
import {
  cutIconFont,
  glyphOf,
  iconGlyphs,
  openFont,
  openWholeFont,
  sourceWords,
  wordsIn,
} from "./icon-font";
import { specValues } from "./tokens";

const SRC = fileURLToPath(new URL("../../", import.meta.url));

const components = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".svelte"))
  .map((file) => ({ file, source: readFileSync(join(SRC, file), "utf8") }));

// Reading a font of 15 MB and cutting it takes seconds on a busy machine.
const SLOW = { timeout: 120_000 };

describe("wordsIn", () => {
  it("finds what could name an icon, in markup and in code", () => {
    const source = `<Icon name="close" /> {on ? 'check_box' : "other"} const icon = \`star\`;`;
    expect(wordsIn(source)).toEqual(["close", "check_box", "other", "star"]);
  });

  it("leaves out prose and parts of longer strings", () => {
    expect(wordsIn(`<!-- close the star --> "close-button" "close star"`)).toEqual([]);
  });
});

describe("the names of icons", () => {
  it("are written out, because the production font has only those it finds", () => {
    const composed = components
      .filter(({ source }) => /<Icon\s[^>]*name=\{[^}]*(\$\{|\+)/.test(source))
      .map(({ file }) => file);
    expect(composed).toEqual([]);
  });

  it("are names the font draws, in every <Icon>", SLOW, async () => {
    const named = components.flatMap(({ source }) =>
      [...source.matchAll(/<Icon\s[^>]*?name="([^"]+)"/g)].map((match) => match[1]),
    );
    const icons = iconGlyphs(await openWholeFont(), named);
    expect(named.length).toBeGreaterThan(50);
    expect(named.filter((name) => !icons.has(name))).toEqual([]);
  });
});

/** The numbers of an outline, and the outline without them. */
const numbers = (path: string) => (path.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
const commands = (path: string) => path.replace(/-?\d+(\.\d+)?/g, "").replace(/[\s,]+/g, "");

describe("the cut icon font", () => {
  it("draws every icon as the whole font does, at rest and filled", SLOW, async () => {
    const { woff2, icons } = await cutIconFont(sourceWords());
    // An icon by its current name, one by an older name, and one named only in code.
    expect(icons).toEqual(expect.arrayContaining(["close", "expand_more", "sports_esports"]));
    // A few hundred icons at most: not every one that can be spelled.
    expect(woff2.length).toBeLessThan(200_000);

    const whole = await openWholeFont();
    const cut = await openFont(woff2);
    const draw = (font: hb.Font, name: string) => {
      const glyph = glyphOf(font, name);
      return glyph === null ? "" : font.glyphToPath(glyph);
    };
    const different: string[] = [];
    for (const fill of [0, 1]) {
      for (const grade of [specValues["icon-grade-on-dark"], specValues["icon-grade-on-light"]]) {
        for (const size of [specValues["icon-size-min"].dp, 24, specValues["icon-size-max"].dp]) {
          for (const font of [whole, cut]) {
            font.setVariations([
              new hb.Variation("FILL", fill),
              new hb.Variation("GRAD", grade),
              new hb.Variation("opsz", size),
              new hb.Variation("wght", specValues["icon-weight"]),
            ]);
          }
          for (const name of icons) {
            const expected = draw(whole, name);
            const actual = draw(cut, name);
            // Cutting the axes rounds the outline to whole units, of which the icon is 960 wide.
            const points = numbers(actual);
            const same =
              expected !== "" &&
              commands(actual) === commands(expected) &&
              numbers(expected).every((value, index) => Math.abs(value - points[index]) <= 2);
            if (!same) different.push(`${name} (fill ${fill}, grade ${grade}, size ${size})`);
          }
        }
      }
    }
    expect(different).toEqual([]);
  });

  it("has a second drawing for most icons, which is why both are asked for", SLOW, async () => {
    const icons = [...iconGlyphs(await openWholeFont(), sourceWords()).values()];
    expect(icons.filter(([atRest, filled]) => atRest !== filled).length).toBeGreaterThan(50);
  });
});
