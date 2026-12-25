/**
 * The icon font of a production build: Material Symbols Rounded, cut down to
 * the icons the app names. The whole font has four thousand; loading it took
 * the app a quarter of a second of every start, with blanks for icons until
 * then, and 5 MB of every download.
 *
 * Every quoted word in src/ that the font draws as an icon counts as a use, so
 * an icon is in the font as soon as the source names it, wherever the name
 * goes before it is drawn. A name put together at run time would be missed:
 * write names out. The font is asked and not the list of names in its package,
 * which leaves out the older names of icons that were renamed.
 *
 * An icon is a ligature of the letters of its name, and most have a second
 * drawing that the font puts in its place when it is filled. Both are asked
 * for by number. Leaving the choice to the subsetter's own rules would keep
 * every icon there is, because all of them can be spelled with the letters.
 *
 * The development server uses the whole font, so a new icon needs no restart.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as hb from "harfbuzzjs";
import type { HtmlTagDescriptor, Plugin } from "vite";
import { specValues } from "./tokens.ts";

const require = createRequire(import.meta.url);
// Required and not imported: the types it comes with are not a module.
const { convert } = require("fontverter") as {
  convert: (font: Buffer, format: "truetype" | "woff2") => Promise<Buffer>;
};

const root = fileURLToPath(new URL("../../../", import.meta.url));
const packageFolder = join(root, "node_modules/material-symbols");
const WHOLE_FONT = join(packageFolder, "material-symbols-rounded.woff2");
/** The stylesheet of the whole font, as app.css imports it. */
const STYLESHEET = "material-symbols/rounded.css";
const CACHE = join(root, "node_modules/.cache/icon-font");

/** What the names of icons are written with. */
const LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789_";

/** The quoted words of a source file that could be the name of an icon. */
export function wordsIn(source: string): string[] {
  return [...source.matchAll(/(["'`])([a-z0-9_]+)\1/g)].map((match) => match[2]);
}

/** Those words in all of the app's source, in order. */
export function sourceWords(): string[] {
  const source = join(root, "src");
  const files = readdirSync(source, { recursive: true, encoding: "utf8" }).filter(
    (file) => /\.(ts|svelte)$/.test(file) && !file.endsWith(".test.ts"),
  );
  const words = files.flatMap((file) => wordsIn(readFileSync(join(source, file), "utf8")));
  return [...new Set(words)].sort();
}

const wholeTruetype = () => convert(readFileSync(WHOLE_FONT), "truetype");

export async function openFont(font: Uint8Array): Promise<hb.Font> {
  const truetype = await convert(Buffer.from(font), "truetype");
  return new hb.Font(new hb.Face(new hb.Blob(new Uint8Array(truetype).buffer), 0));
}

export const openWholeFont = async () => openFont(await wholeTruetype());

/** The one glyph a font draws `text` with, or null when it takes several. */
export function glyphOf(font: hb.Font, text: string): number | null {
  const buffer = new hb.Buffer();
  buffer.addText(text);
  buffer.guessSegmentProperties();
  hb.shape(font, buffer);
  const glyphs = buffer.getGlyphInfos();
  return glyphs.length === 1 ? glyphs[0].codepoint : null;
}

/** The icons among `words`, each with the glyphs that draw it at rest and filled. */
export function iconGlyphs(whole: hb.Font, words: readonly string[]): Map<string, number[]> {
  const draw = (fill: number) => {
    whole.setVariations([new hb.Variation("FILL", fill)]);
    return new Map(words.map((word) => [word, glyphOf(whole, word)]));
  };
  const atRest = draw(0);
  const filled = draw(1);
  // A single letter is one glyph too, but not an icon.
  const letters = new Set([...LETTERS].map((letter) => glyphOf(whole, letter)));
  const icons = new Map<string, number[]>();
  for (const word of words) {
    const glyphs = [atRest.get(word), filled.get(word)].filter((glyph) => glyph != null);
    if (glyphs.length === 2 && !letters.has(glyphs[0])) icons.set(word, glyphs);
  }
  return icons;
}

/** The part of harfbuzz-subset.wasm that `subset` uses; what it passes around are addresses. */
interface Subsetter {
  memory: WebAssembly.Memory;
  _initialize(): void;
  malloc(size: number): number;
  hb_blob_create(data: number, size: number, mode: number, user: number, free: number): number;
  hb_blob_get_data(blob: number, size: number): number;
  hb_blob_get_length(blob: number): number;
  hb_face_create(blob: number, index: number): number;
  hb_face_reference_blob(face: number): number;
  hb_set_add(set: number, value: number): void;
  hb_set_invert(set: number): void;
  hb_set_clear(set: number): void;
  hb_subset_input_create_or_fail(): number;
  hb_subset_input_glyph_set(input: number): number;
  hb_subset_input_unicode_set(input: number): number;
  hb_subset_input_set(input: number, which: number): number;
  hb_subset_input_get_flags(input: number): number;
  hb_subset_input_set_flags(input: number, flags: number): void;
  hb_subset_input_pin_axis_location(
    input: number,
    face: number,
    axis: number,
    value: number,
  ): number;
  hb_subset_input_set_axis_range(
    input: number,
    face: number,
    axis: number,
    min: number,
    max: number,
    normal: number,
  ): number;
  hb_subset_or_fail(face: number, input: number): number;
}

// From hb.h and hb-subset.h.
const MEMORY_MODE_WRITABLE = 2;
const SETS_LAYOUT_FEATURE_TAG = 6;
const FLAGS_NO_LAYOUT_CLOSURE = 0x200;
const tag = (name: string) =>
  [...name].reduce((value, letter) => (value << 8) | letter.charCodeAt(0), 0);

/** A TrueType font with only these glyphs and the letters, and the axes as far as app.css uses them. */
async function subset(truetype: Uint8Array, glyphs: Iterable<number>): Promise<Uint8Array> {
  const code = readFileSync(require.resolve("harfbuzzjs/dist/harfbuzz-subset.wasm"));
  const { instance } = await WebAssembly.instantiate(code);
  // Nothing is freed below: all of it goes with the instance.
  const wasm = instance.exports as unknown as Subsetter;
  wasm._initialize();
  const data = wasm.malloc(truetype.length);
  new Uint8Array(wasm.memory.buffer).set(truetype, data);
  const blob = wasm.hb_blob_create(data, truetype.length, MEMORY_MODE_WRITABLE, 0, 0);
  const face = wasm.hb_face_create(blob, 0);
  const input = wasm.hb_subset_input_create_or_fail();

  const wanted = wasm.hb_subset_input_glyph_set(input);
  for (const glyph of glyphs) wasm.hb_set_add(wanted, glyph);
  const characters = wasm.hb_subset_input_unicode_set(input);
  for (const letter of LETTERS) wasm.hb_set_add(characters, letter.charCodeAt(0));
  const features = wasm.hb_subset_input_set(input, SETS_LAYOUT_FEATURE_TAG);
  wasm.hb_set_clear(features);
  wasm.hb_set_invert(features);
  const flags = wasm.hb_subset_input_get_flags(input);
  wasm.hb_subset_input_set_flags(input, flags | FLAGS_NO_LAYOUT_CLOSURE);

  // One weight, and the grades from dark to light; fill and optical size stay whole.
  const axes =
    wasm.hb_subset_input_pin_axis_location(input, face, tag("wght"), specValues["icon-weight"]) &&
    wasm.hb_subset_input_set_axis_range(
      input,
      face,
      tag("GRAD"),
      specValues["icon-grade-on-dark"],
      specValues["icon-grade-on-light"],
      Number.NaN,
    );
  const result = axes ? wasm.hb_subset_or_fail(face, input) : 0;
  if (!result) throw new Error("The icon font could not be cut");
  const cut = wasm.hb_face_reference_blob(result);
  const start = wasm.hb_blob_get_data(cut, 0);
  return new Uint8Array(wasm.memory.buffer.slice(start, start + wasm.hb_blob_get_length(cut)));
}

/** The whole font cut down to the icons among `words`. */
export async function cutIconFont(
  words: readonly string[],
): Promise<{ woff2: Uint8Array; icons: string[] }> {
  const truetype = await wholeTruetype();
  const icons = iconGlyphs(await openFont(truetype), words);
  const cut = await subset(truetype, [...icons.values()].flat());
  return { woff2: await convert(Buffer.from(cut), "woff2"), icons: [...icons.keys()] };
}

/**
 * The cut font as a file, with a copy of the package's stylesheet that names
 * it. Made again only when the words, the font or this module change.
 */
async function cachedStylesheet(): Promise<string> {
  const words = sourceWords();
  const key = createHash("sha256")
    .update(JSON.stringify(words))
    .update(readFileSync(join(packageFolder, "package.json")))
    .update(readFileSync(fileURLToPath(import.meta.url)))
    .digest("hex")
    .slice(0, 16);
  const folder = join(CACHE, key);
  const stylesheet = join(folder, "icons.css");
  if (!existsSync(stylesheet)) {
    const css = readFileSync(join(packageFolder, "rounded.css"), "utf8");
    const url = "./material-symbols-rounded.woff2";
    if (!css.includes(url)) throw new Error(`${STYLESHEET} no longer names ${url}`);
    const { woff2 } = await cutIconFont(words);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "icons.woff2"), woff2);
    // Last, because its presence says that the font is complete.
    writeFileSync(stylesheet, css.replace(url, "./icons.woff2"));
  }
  return stylesheet;
}

/** Fonts the first screen is drawn with: fetched with the page, not once its text is laid out. */
const FIRST_FONTS = /(^|\/)(icons|roboto-flex-latin-wght-normal)-[^/]+\.woff2$/;

export function iconFont(): Plugin {
  return {
    name: "landrop:icon-font",
    apply: "build",
    async config() {
      return { resolve: { alias: { [STYLESHEET]: await cachedStylesheet() } } };
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, { bundle }) {
        return Object.keys(bundle ?? {})
          .filter((file) => FIRST_FONTS.test(file))
          .map((file): HtmlTagDescriptor => ({
            tag: "link",
            attrs: {
              rel: "preload",
              as: "font",
              type: "font/woff2",
              href: `/${file}`,
              crossorigin: true,
            },
            injectTo: "head",
          }));
      },
    },
  };
}
