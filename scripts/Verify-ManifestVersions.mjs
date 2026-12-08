#!/usr/bin/env node
// One version, four records: package.json, src-tauri/tauri.conf.json, the
// [package] table of src-tauri/Cargo.toml and that crate's entry in Cargo.lock.
// CI runs this on every push; the release workflow adds --tag so a tag can
// never publish a version other than the one it names.
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const STABLE_VERSION = /^\d+\.\d+\.\d+$/;

/** Reads a string field from the [package] table of a Cargo manifest. */
export function cargoPackageField(manifest, field) {
  let table = "";
  for (const line of manifest.split(/\r?\n/)) {
    const header = line.match(/^\s*\[{1,2}\s*([^\]]+?)\s*\]{1,2}\s*(?:#.*)?$/);
    if (header) {
      table = header[1];
      continue;
    }
    if (table !== "package") continue;
    const entry = line.match(/^\s*([A-Za-z0-9_-]+)\s*=\s*"([^"]*)"\s*(?:#.*)?$/);
    if (entry && entry[1] === field) return entry[2];
  }
  return undefined;
}

/** Reads the version Cargo.lock records for one crate, if it records exactly one. */
export function lockedVersion(lockfile, crateName) {
  const versions = lockfile
    .split(/^\[\[package\]\]\s*$/m)
    .filter((block) => block.match(/^name\s*=\s*"([^"]*)"/m)?.[1] === crateName)
    .map((block) => block.match(/^version\s*=\s*"([^"]*)"/m)?.[1]);
  return versions.length === 1 ? versions[0] : undefined;
}

export function readVersions(root) {
  const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
  const manifest = read("src-tauri/Cargo.toml");
  const crateName = cargoPackageField(manifest, "name");
  return {
    "package.json": JSON.parse(read("package.json")).version,
    "src-tauri/tauri.conf.json": JSON.parse(read("src-tauri/tauri.conf.json")).version,
    "src-tauri/Cargo.toml": cargoPackageField(manifest, "version"),
    "src-tauri/Cargo.lock": crateName
      ? lockedVersion(read("src-tauri/Cargo.lock"), crateName)
      : undefined,
  };
}

/** Returns the single shared version, or throws naming every record that disagrees. */
export function checkVersions(versions, tag) {
  const records = { ...versions };
  if (tag !== undefined) {
    if (!/^v\d+\.\d+\.\d+$/.test(tag)) {
      throw new Error(`Release tags must use stable SemVer form vMAJOR.MINOR.PATCH (got "${tag}")`);
    }
    records.tag = tag.slice(1);
  }
  const listing = Object.entries(records)
    .map(([source, version]) => `  ${source}: ${version ?? "(not found)"}`)
    .join("\n");
  const distinct = new Set(Object.values(records));
  if (distinct.size !== 1 || distinct.has(undefined)) {
    throw new Error(`Versions do not match:\n${listing}`);
  }
  const [version] = distinct;
  if (!STABLE_VERSION.test(version)) {
    throw new Error(`Version must be MAJOR.MINOR.PATCH:\n${listing}`);
  }
  return version;
}

function main(args) {
  let tag;
  if (args.length === 2 && args[0] === "--tag") tag = args[1];
  else if (args.length !== 0) {
    throw new Error("Usage: node Verify-ManifestVersions.mjs [--tag vMAJOR.MINOR.PATCH]");
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const versions = readVersions(root);
  const version = checkVersions(versions, tag);
  const sources = [...Object.keys(versions), ...(tag === undefined ? [] : [`tag ${tag}`])];
  console.log(`Verified version ${version} in ${sources.join(", ")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`Version check failed: ${error.message}`);
    process.exitCode = 1;
  }
}
