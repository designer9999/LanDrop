import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  MAX_RENDERED_BYTES,
  formatReleaseNotes,
  formatTaggedNotes,
} from "./Format-ReleaseNotes.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tree = {
  "SECURITY.md": "file",
  "docs/releases/v1.0.0.md": "file",
  "docs/release/android-signing.md": "file",
  "docs/architecture": "directory",
  "docs/my notes.md": "file",
  "assets/branding/landrop-icon.png": "file",
};
const options = {
  notesPath: "docs/releases/v1.2.3.md",
  repository: "example/app",
  tag: "v1.2.3",
  exists: (repoPath) => tree[repoPath],
};
const base = "https://github.com/example/app";
const format = (markdown, overrides = {}) =>
  formatReleaseNotes(markdown, { ...options, ...overrides });

test("pins repository-relative links to the release tag", () => {
  assert.equal(
    format("See [signing](../release/android-signing.md#custody) and [1.0](v1.0.0.md).\n"),
    `See [signing](${base}/blob/v1.2.3/docs/release/android-signing.md#custody) and ` +
      `[1.0](${base}/blob/v1.2.3/docs/releases/v1.0.0.md).\n`,
  );
  assert.equal(
    format('[policy](../../SECURITY.md "Security policy") and [root](/SECURITY.md)\n'),
    `[policy](${base}/blob/v1.2.3/SECURITY.md "Security policy") and ` +
      `[root](${base}/blob/v1.2.3/SECURITY.md)\n`,
  );
});

test("links directories as trees, images as raw files and encodes paths", () => {
  assert.equal(
    format("[docs](../architecture/)\n"),
    `[docs](${base}/tree/v1.2.3/docs/architecture)\n`,
  );
  assert.equal(
    format("![icon](../../assets/branding/landrop-icon.png)\n"),
    `![icon](${base}/raw/v1.2.3/assets/branding/landrop-icon.png)\n`,
  );
  assert.equal(
    format("[![icon](../../assets/branding/landrop-icon.png)](../../SECURITY.md)\n"),
    `[![icon](${base}/raw/v1.2.3/assets/branding/landrop-icon.png)](${base}/blob/v1.2.3/SECURITY.md)\n`,
  );
  assert.equal(
    format("[notes](<../my notes.md>) [same](../my%20notes.md)\n"),
    `[notes](${base}/blob/v1.2.3/docs/my%20notes.md) [same](${base}/blob/v1.2.3/docs/my%20notes.md)\n`,
  );
});

test("leaves absolute links, anchors, code and plain text exactly as written", () => {
  const untouched = [
    "# Title",
    "",
    "[site](https://example.com/a_(b)) [mail](mailto:a@example.com) [top](#title) <https://example.com>",
    "Use `[text](missing.md)` in prose and array[0] in code.",
    "```md",
    "[inside a fence](missing.md)",
    "```",
    "~~~~",
    "[also fenced](missing.md)",
    "```",
    "~~~~",
    "[spaced](<https://example.com/a b>)",
    "",
  ].join("\n");
  assert.equal(format(untouched), untouched);
});

test("rewrites reference-style definitions", () => {
  assert.equal(
    format(
      'See [the policy][sec].\n\n[sec]: ../../SECURITY.md "Policy"\n[web]: https://example.com\n',
    ),
    `See [the policy][sec].\n\n[sec]: ${base}/blob/v1.2.3/SECURITY.md "Policy"\n[web]: https://example.com\n`,
  );
});

test("normalizes line endings and surrounding blank lines", () => {
  assert.equal(format("\r\n# Title\r\n\r\nText\r\n\r\n"), "# Title\n\nText\n");
});

test("fails on links that would be broken on the Releases page", () => {
  assert.throws(
    () => format("[gone](../missing.md)\n"),
    /does not resolve to a file \(docs\/missing\.md\)/,
  );
  assert.throws(() => format("[up](../../../etc/passwd)\n"), /outside the repository/);
  assert.throws(() => format("[bad](%E0%A4%A.md)\n"), /percent-encoding/);
  assert.throws(() => format('<a href="../../SECURITY.md">policy</a>\n'), /raw HTML/);
  assert.throws(() => format('<img src="icon.png">\n'), /raw HTML/);
  assert.equal(
    format('<a href="https://example.com">ok</a>\n'),
    '<a href="https://example.com">ok</a>\n',
  );
});

test("rejects notes too large for the updater manifest and malformed repositories", () => {
  assert.throws(() => format("x".repeat(MAX_RENDERED_BYTES)), /limit is 24000/);
  assert.equal(format("x".repeat(MAX_RENDERED_BYTES - 1)).length, MAX_RENDERED_BYTES);
  for (const repository of [undefined, "", "app", "a/b/c", "a b/c"]) {
    assert.throws(() => format("text\n", { repository }), /OWNER\/NAME/);
  }
});

test("requires a stable tag with a notes file", () => {
  for (const tag of [undefined, "2.0.1", "v2.0", "v2.0.1-beta.1", "../v2.0.1"]) {
    assert.throws(
      () => formatTaggedNotes({ root, tag, repository: "example/app" }),
      /stable SemVer/,
    );
  }
  assert.throws(
    () => formatTaggedNotes({ root, tag: "v0.0.0", repository: "example/app" }),
    /Release notes are missing: docs\/releases\/v0\.0\.0\.md/,
  );
});

test("docs/releases holds only tagged notes, and every one renders without a broken link", () => {
  const directory = path.join(root, "docs", "releases");
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  const notes = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  assert.deepEqual(
    entries.filter((entry) => !entry.isFile()).map((entry) => entry.name),
    ["verification"],
    "docs/releases may contain release notes and the verification directory only",
  );
  assert(notes.length > 0, "no release notes found");
  for (const name of notes) {
    assert.match(name, /^v\d+\.\d+\.\d+\.md$/, `${name}: release notes are named after their tag`);
    const rendered = formatTaggedNotes({
      root,
      tag: name.slice(0, -3),
      repository: "example/app",
    });
    assert.doesNotMatch(
      rendered,
      /\]\((?!https?:|mailto:|#)/,
      `${name}: relative link left behind`,
    );
  }
});
