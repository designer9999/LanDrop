/**
 * Finds values in a stylesheet or component that should have come from a
 * token: raw durations and easings, font sizes, weights and tracking, corner
 * radii, colours, z-indexes and shadows. Used by token-usage.test.ts. It
 * also rejects two kinds of transition that glitch: `transition: all`, and a
 * corner that morphs from or to md.sys.shape.corner.full.
 *
 * The rules read source text line by line, except the corner morph, which
 * reads a declaration block; comments are ignored. They are
 * deliberately simple: what they miss, review catches, and what they flag is
 * always a literal that has a token.
 */

export interface Violation {
  line: number;
  rule: string;
  text: string;
}

interface Rule {
  name: string;
  pattern: RegExp;
}

/** A number with a unit, not part of an identifier or a custom property name. */
const NUMBER = String.raw`(?<![\w.-])-?\d*\.?\d+`;

const NAMED_COLORS = [
  "aqua",
  "black",
  "blue",
  "brown",
  "crimson",
  "cyan",
  "fuchsia",
  "gold",
  "gray",
  "green",
  "grey",
  "indigo",
  "lime",
  "magenta",
  "maroon",
  "navy",
  "olive",
  "orange",
  "pink",
  "purple",
  "red",
  "silver",
  "teal",
  "violet",
  "white",
  "yellow",
].join("|");

/** Utilities whose arbitrary value (`name-[…]`) would bypass a token scale. */
const ARBITRARY_PREFIXES =
  "text|bg|border|outline|ring|fill|stroke|shadow|rounded|tracking|leading|font|duration|delay|ease|z";

const RULES: readonly Rule[] = [
  { name: "raw duration", pattern: new RegExp(`${NUMBER}m?s\\b`) },
  { name: "raw easing", pattern: /cubic-bezier\(|(?<![\w-])steps\(/ },
  { name: "raw easing", pattern: /(?<![\w-])ease(?:-in|-out|-in-out)?(?![\w-])/ },
  { name: "raw easing", pattern: /(?<![\w-])linear(?![\w(-])/ },
  { name: "raw font size", pattern: new RegExp(`font-size\\s*:\\s*${NUMBER}(?:px|rem|em|pt)`) },
  {
    name: "raw font weight",
    pattern: /font-weight\s*:\s*(?:\d|bold|bolder|lighter|normal)/,
  },
  {
    name: "raw letter spacing",
    pattern: /letter-spacing\s*:\s*(?!\s|var\(|inherit|initial|unset)/,
  },
  {
    name: "raw corner radius",
    pattern: new RegExp(`border(?:-[a-z]+)*-radius\\s*:[^;}"']*?${NUMBER}(?:px|%|rem|em)`),
  },
  {
    name: "raw colour",
    pattern: /(?<![\w&])#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![\w-])/,
  },
  { name: "raw colour", pattern: /(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/ },
  {
    name: "raw colour",
    pattern: new RegExp(
      `(?<![\\w-])(?:color|background(?:-color)?|border(?:-[a-z]+)*|outline(?:-color)?|fill|stroke|caret-color|accent-color|text-decoration(?:-color)?|box-shadow|text-shadow)\\s*:[^;}]*?(?<![\\w-])(?:${NAMED_COLORS})(?![\\w-])`,
    ),
  },
  { name: "literal z-index", pattern: /z-index\s*:\s*-?\d/ },
  { name: "literal z-index", pattern: /(?<![\w-])-?z-\d+(?![\w-])/ },
  {
    name: "raw shadow",
    pattern: /box-shadow\s*:\s*(?!\s|var\(|none|inherit|initial|unset)/,
  },
  { name: "raw duration", pattern: /(?<![\w-])(?:duration|delay)-\d+(?![\w-])/ },
  {
    // Tailwind's default scales are cleared in app.css; these classes no
    // longer compile to anything.
    name: "off-scale class",
    pattern:
      /(?<![\w-])(?:text-(?:lg|xl|[3-9]xl)|rounded(?:-[a-z]{1,2})?-[234]xl|shadow-(?:2xs|xs|sm|md|lg|xl|2xl|inner)|font-(?:thin|extralight|light|extrabold|black|sans|serif)|tracking-(?:tighter|tight|normal|wide|wider|widest)|leading-(?:tight|snug|normal|loose)|animate-(?:spin|ping|pulse|bounce)|(?:sm|md|lg|xl|2xl):[a-z-])/,
  },
  {
    name: "arbitrary value",
    pattern: new RegExp(`(?<![\\w-])(?:${ARBITRARY_PREFIXES})-\\[(?!var\\(|--)[^\\]]*\\]`),
  },
  {
    // A transition names what it animates, so a spring meant for one
    // property never drives another (and nothing animates layout by accident).
    name: "transition all",
    pattern:
      /(?<![\w-])transition(?:-property)?\s*:\s*all(?![\w-])|(?<![\w-])transition-all(?![\w-])/,
  },
  {
    // The class form of the rule below: a fully rounded element on a spatial spring.
    name: "full corner morph",
    pattern:
      /^(?=.*(?<![\w-])rounded-full(?![\w-]))(?=.*(?<![\w-])spring-(?:fast|default|slow)-spatial(?![\w-]))/,
  },
];

/** A declaration block whose transition animates corners. */
const ANIMATES_CORNERS =
  /(?<![\w-])transition(?:-property)?\s*:[^;}]*(?:border(?:-[a-z]+)*-radius|(?<![\w-])all(?![\w-]))/;
/** A corner taken from md.sys.shape.corner.full, directly or through the Tailwind theme. */
const FULL_CORNER =
  /border(?:-[a-z]+)*-radius\s*:[^;}]*--(?:md-sys-shape-corner|radius)-full(?![\w-])/;

/** Replace comments with spaces, keeping every line where it was. */
export function stripComments(source: string): string {
  const blank = (match: string) => match.replace(/[^\n]/g, " ");
  return source
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|\s)\/\/[^\n]*/g, (match, lead: string) => lead + blank(match.slice(lead.length)));
}

export function findViolations(source: string): Violation[] {
  const violations: Violation[] = [];
  const stripped = stripComments(source);
  const lines = stripped.split("\n");
  lines.forEach((text, index) => {
    const seen = new Set<string>();
    for (const rule of RULES) {
      if (seen.has(rule.name) || !rule.pattern.test(text)) continue;
      seen.add(rule.name);
      violations.push({ line: index + 1, rule: rule.name, text: text.trim() });
    }
  });
  violations.push(...findFullCornerMorphs(stripped, lines));
  return violations.sort((a, b) => a.line - b.line);
}

/**
 * Declaration blocks that animate border-radius while a corner is
 * md.sys.shape.corner.full. Its 9999px is no length to morph from: a spatial
 * spring's overshoot carries it far below zero, a square corner, before it
 * snaps to the target (tokens.ts, fullCornerPx). A corner that morphs is
 * fully rounded at half the element's height.
 */
function findFullCornerMorphs(stripped: string, lines: readonly string[]): Violation[] {
  const found: Violation[] = [];
  for (const block of stripped.matchAll(/\{([^{}]*)\}/g)) {
    const body = block[1] ?? "";
    const full = ANIMATES_CORNERS.test(body) ? FULL_CORNER.exec(body) : null;
    if (!full) continue;
    const line = stripped.slice(0, block.index + 1 + full.index).split("\n").length;
    found.push({ line, rule: "full corner morph", text: (lines[line - 1] ?? "").trim() });
  }
  return found;
}
