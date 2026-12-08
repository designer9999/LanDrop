import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  cargoPackageField,
  checkVersions,
  lockedVersion,
  readVersions,
} from "./Verify-ManifestVersions.mjs";

const agreed = {
  "package.json": "2.0.1",
  "src-tauri/tauri.conf.json": "2.0.1",
  "src-tauri/Cargo.toml": "2.0.1",
  "src-tauri/Cargo.lock": "2.0.1",
};

test("the repository's manifests and lockfile record one version", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  assert.match(checkVersions(readVersions(root)), /^\d+\.\d+\.\d+$/);
});

test("the Node.js and pnpm pins agree wherever they are written", () => {
  // CI installs Node.js from .nvmrc and pnpm from packageManager; pnpm itself
  // enforces devEngines on developer machines. They must name the same releases.
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const nvmrc = fs.readFileSync(path.join(root, ".nvmrc"), "utf8").trim();
  assert.match(nvmrc, /^\d+\.\d+\.\d+$/, ".nvmrc must pin an exact Node.js release");
  assert.equal(manifest.devEngines.runtime.name, "node");
  assert.equal(
    manifest.devEngines.runtime.version,
    nvmrc,
    "devEngines.runtime differs from .nvmrc",
  );
  assert.equal(manifest.devEngines.packageManager.name, "pnpm");
  assert.equal(
    manifest.packageManager,
    `pnpm@${manifest.devEngines.packageManager.version}`,
    "packageManager differs from devEngines.packageManager",
  );
});

test("reads the version from the [package] table only", () => {
  const manifest = [
    "[workspace.package]",
    'version = "9.9.9"',
    "",
    "[package]",
    'name = "landrop" # the app crate',
    'version = "2.0.1"',
    'edition = "2024"',
    "",
    "[dependencies]",
    'version = "0.0.1"',
    'tauri = { version = "2.13", features = [] }',
    "",
  ].join("\r\n");
  assert.equal(cargoPackageField(manifest, "version"), "2.0.1");
  assert.equal(cargoPackageField(manifest, "name"), "landrop");
  assert.equal(cargoPackageField("[package]\nversion.workspace = true\n", "version"), undefined);
  assert.equal(cargoPackageField('[dependencies]\nversion = "1.0.0"\n', "version"), undefined);
});

test("reads the app crate's version from Cargo.lock", () => {
  const lockfile = [
    "version = 4",
    "",
    "[[package]]",
    'name = "landrop-helper"',
    'version = "0.1.0"',
    "",
    "[[package]]",
    'name = "landrop"',
    'version = "2.0.1"',
    "dependencies = [",
    ' "tauri",',
    "]",
    "",
  ].join("\n");
  assert.equal(lockedVersion(lockfile, "landrop"), "2.0.1");
  assert.equal(lockedVersion(lockfile, "missing"), undefined);
  // Two entries with one name are ambiguous, so neither is trusted.
  assert.equal(lockedVersion(`${lockfile}\n${lockfile}`, "landrop"), undefined);
});

test("accepts matching versions with and without a tag", () => {
  assert.equal(checkVersions(agreed), "2.0.1");
  assert.equal(checkVersions(agreed, "v2.0.1"), "2.0.1");
});

test("names every record when one disagrees or is missing", () => {
  assert.throws(
    () => checkVersions({ ...agreed, "src-tauri/Cargo.toml": "2.0.0" }),
    /package\.json: 2\.0\.1\n {2}src-tauri\/tauri\.conf\.json: 2\.0\.1\n {2}src-tauri\/Cargo\.toml: 2\.0\.0/,
  );
  assert.throws(
    () => checkVersions({ ...agreed, "src-tauri/Cargo.lock": undefined }),
    /Cargo\.lock: \(not found\)/,
  );
  assert.throws(() => checkVersions(agreed, "v2.0.2"), /tag: 2\.0\.2/);
});

test("rejects tags and versions that are not stable SemVer", () => {
  for (const tag of ["2.0.1", "v2.0", "v2.0.1-beta.1", "v2.0.1 ", "release-2.0.1", ""]) {
    assert.throws(() => checkVersions(agreed, tag), /stable SemVer/, tag);
  }
  const prerelease = Object.fromEntries(Object.keys(agreed).map((key) => [key, "2.1.0-rc.1"]));
  assert.throws(() => checkVersions(prerelease), /MAJOR\.MINOR\.PATCH/);
});
