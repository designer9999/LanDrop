#!/usr/bin/env node
// Release notes live in docs/releases/vX.Y.Z.md and link to other files in the
// repository with relative paths. GitHub shows a release body outside the
// repository tree, and the in-app updater shows the same text, so those links
// would break. This script rewrites every repository-relative link to an
// absolute URL pinned to the release tag, and fails when a link points to a
// file that does not exist.
import { Buffer } from "node:buffer";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

// The rendered text is also the `notes` field of latest.json, which every
// installed app downloads when it checks for updates, so it is kept small. The
// cap also stays well below the 32,767 characters Windows allows in one
// environment variable, should the notes ever pass through an action input.
export const MAX_RENDERED_BYTES = 24_000;

const ABSOLUTE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

function resolveTarget(target, { notesPath, repository, tag, exists, image }) {
  if (target === "" || target.startsWith("#") || ABSOLUTE.test(target)) return target;
  const suffixAt = target.search(/[?#]/);
  const rawPath = suffixAt === -1 ? target : target.slice(0, suffixAt);
  const suffix = suffixAt === -1 ? "" : target.slice(suffixAt);
  let decoded;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    throw new Error(`${notesPath}: link "${target}" is not valid percent-encoding`);
  }
  const resolved = decoded.startsWith("/")
    ? path.posix.normalize(decoded.slice(1))
    : path.posix.normalize(path.posix.join(path.posix.dirname(notesPath), decoded));
  if (resolved === ".." || resolved.startsWith("../") || path.posix.isAbsolute(resolved)) {
    throw new Error(`${notesPath}: link "${target}" points outside the repository`);
  }
  const repoPath = resolved.replace(/\/+$/, "");
  const kind = repoPath === "." ? "directory" : exists(repoPath);
  if (kind !== "file" && kind !== "directory") {
    throw new Error(`${notesPath}: link "${target}" does not resolve to a file (${repoPath})`);
  }
  const view = kind === "directory" ? "tree" : image ? "raw" : "blob";
  const encoded =
    repoPath === "." ? "" : `/${repoPath.split("/").map(encodeURIComponent).join("/")}`;
  return `https://github.com/${repository}/${view}/${encodeURIComponent(tag)}${encoded}${suffix}`;
}

/** True when the "]" at `closeAt` ends an image's alt text ("![...]") rather than link text. */
function closesImage(text, closeAt) {
  let depth = 0;
  for (let at = closeAt; at >= 0; at--) {
    if (text[at - 1] === "\\") continue;
    if (text[at] === "]") depth++;
    else if (text[at] === "[" && --depth === 0) return text[at - 1] === "!";
  }
  return false;
}

function rewriteProse(text, context) {
  // Raw HTML is not rewritten, so a relative href/src there would ship broken.
  const html = text.match(/\b(?:href|src)\s*=\s*["']?(?![a-z][a-z0-9+.-]*:|\/\/|#)[^"'\s>]+/i);
  if (html) {
    throw new Error(`${context.notesPath}: use a Markdown link instead of raw HTML (${html[0]})`);
  }
  return text.replace(
    /\]\(\s*(<[^>\n]*>|[^)\s]*)((?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*)\)/g,
    (match, rawTarget, title, offset) => {
      const target = rawTarget.startsWith("<") ? rawTarget.slice(1, -1) : rawTarget;
      const resolved = resolveTarget(target, { ...context, image: closesImage(text, offset) });
      // Absolute links and in-page anchors are left exactly as written.
      return resolved === target ? match : `](${resolved}${title})`;
    },
  );
}

/**
 * Rewrites repository-relative Markdown links to absolute, tag-pinned URLs.
 * `notesPath` is the notes file's path from the repository root (POSIX separators);
 * `exists(repoPath)` returns "file", "directory" or undefined.
 */
export function formatReleaseNotes(markdown, { notesPath, repository, tag, exists }) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository ?? "")) {
    throw new Error(`Repository must be OWNER/NAME (got "${repository}")`);
  }
  const context = { notesPath, repository, tag, exists };
  let fence = null;
  const lines = markdown.split(/\r?\n/).map((line) => {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      return line;
    }
    if (marker) {
      fence = marker;
      return line;
    }
    // Reference-style definition: [label]: target "optional title"
    const definition = line.match(/^( {0,3}\[[^\]]+\]:\s*)(<[^>]*>|\S+)(.*)$/);
    if (definition) {
      const [, label, rawTarget, rest] = definition;
      const target = rawTarget.startsWith("<") ? rawTarget.slice(1, -1) : rawTarget;
      const resolved = resolveTarget(target, { ...context, image: false });
      return resolved === target ? line : `${label}${resolved}${rest}`;
    }
    // Leave inline code untouched; rewrite links in the prose around it.
    return line
      .split(/(`+[^`]*`+)/)
      .map((part, index) => (index % 2 === 1 ? part : rewriteProse(part, context)))
      .join("");
  });
  const rendered = `${lines.join("\n").trim()}\n`;
  const bytes = Buffer.byteLength(rendered, "utf8");
  if (bytes > MAX_RENDERED_BYTES) {
    throw new Error(
      `${notesPath}: rendered notes are ${bytes} bytes; the limit is ${MAX_RENDERED_BYTES}. ` +
        "Shorten the notes and link to a document for detail.",
    );
  }
  return rendered;
}

export function repositoryExists(root) {
  return (repoPath) => {
    const stat = fs.statSync(path.join(root, ...repoPath.split("/")), { throwIfNoEntry: false });
    return stat?.isFile() ? "file" : stat?.isDirectory() ? "directory" : undefined;
  };
}

/** Renders docs/releases/<tag>.md from the working tree at `root`. */
export function formatTaggedNotes({ root, tag, repository }) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag ?? "")) {
    throw new Error(`Release tags must use stable SemVer form vMAJOR.MINOR.PATCH (got "${tag}")`);
  }
  const notesPath = `docs/releases/${tag}.md`;
  const file = path.join(root, ...notesPath.split("/"));
  if (!fs.existsSync(file)) throw new Error(`Release notes are missing: ${notesPath}`);
  return formatReleaseNotes(fs.readFileSync(file, "utf8"), {
    notesPath,
    repository,
    tag,
    exists: repositoryExists(root),
  });
}

function main(args) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    const known = ["--tag", "--repository", "--output", "--github-output"].includes(key);
    if (!known || args[i + 1] === undefined || options[key] !== undefined) {
      throw new Error(
        "Usage: node Format-ReleaseNotes.mjs --tag vX.Y.Z [--repository OWNER/NAME] " +
          "[--output FILE] [--github-output NAME]",
      );
    }
    options[key] = args[i + 1];
  }
  const rendered = formatTaggedNotes({
    root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
    tag: options["--tag"],
    repository: options["--repository"] ?? process.env.GITHUB_REPOSITORY,
  });
  if (options["--github-output"]) {
    if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(options["--github-output"])) {
      throw new Error("--github-output must be a step output name");
    }
    if (!process.env.GITHUB_OUTPUT) throw new Error("GITHUB_OUTPUT is not set");
    const delimiter = `notes_${crypto.randomUUID()}`;
    fs.appendFileSync(
      process.env.GITHUB_OUTPUT,
      `${options["--github-output"]}<<${delimiter}\n${rendered}${delimiter}\n`,
    );
  }
  if (options["--output"]) fs.writeFileSync(options["--output"], rendered);
  if (!options["--output"] && !options["--github-output"]) process.stdout.write(rendered);
  else console.log(`Rendered ${options["--tag"]} release notes (${rendered.length} characters)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`Release notes check failed: ${error.message}`);
    process.exitCode = 1;
  }
}
