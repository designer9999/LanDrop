#!/usr/bin/env node
// Writes latest.json, the manifest the desktop app's updater downloads, from
// the files attached to the draft release.
//
// tauri-action can write this file, but each upload reads the copy on the
// release, adds its own platforms and replaces it, so builds that upload at
// the same time lose each other's entries. The release workflow therefore
// builds every platform at once with that switched off, and publish-release
// runs this script once, after every build has uploaded its bundles and their
// .sig files.
//
// The result has the shape tauri-action 0.6.2 wrote for these bundles. The
// test builds it from the v2.1.0 asset list and compares it with the manifest
// published for v2.1.0 (scripts/fixtures/latest-v2.1.0.json). The asset names
// are the ones tauri-action 0.6 uploads; a change of tauri-action major
// version or of bundle targets has to change this table too.
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

// One row per updater bundle. `asset` is the uploaded file name after the
// product name. Every bundle is listed under the plain "{os}-{arch}" key and
// under "{os}-{arch}-{bundle}", exactly as tauri-action listed them. The order
// is the order of the v2.1.0 manifest; the updater does not depend on it.
export const UPDATER_BUNDLES = [
  {
    keys: ["windows-x86_64", "windows-x86_64-nsis"],
    asset: (version) => `_${version}_x64-setup.exe`,
  },
  { keys: ["darwin-x86_64", "darwin-x86_64-app"], asset: () => "_x64.app.tar.gz" },
  { keys: ["darwin-aarch64", "darwin-aarch64-app"], asset: () => "_aarch64.app.tar.gz" },
  {
    keys: ["linux-x86_64", "linux-x86_64-appimage"],
    asset: (version) => `_${version}_amd64.AppImage`,
  },
  { keys: ["linux-x86_64-deb"], asset: (version) => `_${version}_amd64.deb` },
];

// A Tauri updater signature file is the base64 encoding of a minisign
// signature, whose first line is an "untrusted comment".
function checkSignature(name, signature, version) {
  if (!/^[A-Za-z0-9+/]+=*$/.test(signature)) {
    throw new Error(`${name} is not a base64 updater signature`);
  }
  const decoded = Buffer.from(signature, "base64").toString("utf8");
  if (!decoded.startsWith("untrusted comment: ")) {
    throw new Error(`${name} does not decode to a minisign signature`);
  }
  // Match the desktop plugin's requireSignedVersion before publishing a feed.
  // The plugin itself authenticates the comment and artifact against the embedded key.
  const comment = decoded.split(/\r?\n/)[2];
  if (
    !comment?.startsWith("trusted comment: ") ||
    !comment.split("\t").includes(`version:${version}`)
  ) {
    throw new Error(`${name} is missing the signed version ${version}`);
  }
}

export function buildUpdaterManifest({
  tag,
  repository,
  productName,
  notes,
  pubDate,
  assetNames,
  readSignature,
}) {
  const version = /^v(\d+\.\d+\.\d+)$/.exec(tag)?.[1];
  if (!version) throw new Error(`Release tag must look like vMAJOR.MINOR.PATCH (got "${tag}")`);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? "")) {
    throw new Error(`Repository must look like OWNER/NAME (got "${repository}")`);
  }
  if (!/^[\w.-]+$/.test(productName ?? "")) {
    throw new Error(`Unexpected product name "${productName}"`);
  }
  if (typeof notes !== "string" || notes.trim() === "") throw new Error("Release notes are empty");
  if (Number.isNaN(Date.parse(pubDate))) throw new Error(`Invalid publication date "${pubDate}"`);

  const present = new Set(assetNames);
  const claimedSignatures = new Set();
  const platforms = {};
  for (const bundle of UPDATER_BUNDLES) {
    const asset = `${productName}${bundle.asset(version)}`;
    const signatureName = `${asset}.sig`;
    if (!present.has(asset)) throw new Error(`Updater bundle is missing: ${asset}`);
    if (!present.has(signatureName))
      throw new Error(`Updater signature is missing: ${signatureName}`);
    // Used exactly as read, like tauri-action did: the file has no newline.
    const signature = readSignature(signatureName);
    checkSignature(signatureName, signature, version);
    claimedSignatures.add(signatureName);
    const url =
      `https://github.com/${repository}/releases/download/` +
      `${encodeURIComponent(tag)}/${encodeURIComponent(asset)}`;
    for (const key of bundle.keys) platforms[key] = { signature, url };
  }

  // A signature that no row claims is a bundle this table does not know (a
  // new bundle target, for example). Fail rather than publish a manifest that
  // silently leaves it out.
  const unclaimed = assetNames.filter(
    (name) => name.endsWith(".sig") && !claimedSignatures.has(name),
  );
  if (unclaimed.length > 0) {
    throw new Error(`Signed assets with no updater entry: ${unclaimed.join(", ")}`);
  }

  // tauri-action received the notes as an action input, which trims them.
  return { version, notes: notes.trim(), pub_date: pubDate, platforms };
}

// The same layout tauri-action wrote: two-space indentation, no final newline.
export function serializeManifest(manifest) {
  return JSON.stringify(manifest, null, 2);
}

export function readProductName(root) {
  const config = JSON.parse(fs.readFileSync(path.join(root, "src-tauri/tauri.conf.json"), "utf8"));
  return config.productName;
}

function main(args) {
  const options = {};
  const known = ["--assets", "--tag", "--notes", "--output", "--repository"];
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    if (!known.includes(key) || args[i + 1] === undefined || options[key] !== undefined) {
      options.invalid = true;
      break;
    }
    options[key] = args[i + 1];
  }
  if (options.invalid || !options["--assets"] || !options["--tag"] || !options["--notes"]) {
    throw new Error(
      "Usage: node Build-UpdaterManifest.mjs --assets DIR --tag vX.Y.Z --notes FILE " +
        "[--output FILE] [--repository OWNER/NAME]",
    );
  }
  const assetsDir = options["--assets"];
  const assetNames = fs
    .readdirSync(assetsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    // Written by an earlier attempt of publish-release; both are rebuilt.
    .filter((name) => name !== "latest.json" && name !== "SHA256SUMS");
  const manifest = buildUpdaterManifest({
    tag: options["--tag"],
    repository: options["--repository"] ?? process.env.GITHUB_REPOSITORY,
    productName: readProductName(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")),
    notes: fs.readFileSync(options["--notes"], "utf8"),
    pubDate: new Date().toISOString(),
    assetNames,
    readSignature: (name) => fs.readFileSync(path.join(assetsDir, name), "utf8"),
  });
  // Android verifies the APK against the installed signing certificate. Its
  // checksum is separate from the desktop plugin's minisign platform records.
  const apk = "landrop-android-arm64-release.apk";
  if (assetNames.includes(apk)) {
    manifest.androidSha256 = createHash("sha256")
      .update(fs.readFileSync(path.join(assetsDir, apk)))
      .digest("hex");
  }
  const text = serializeManifest(manifest);
  if (options["--output"]) {
    fs.writeFileSync(options["--output"], text);
    console.log(
      `Wrote ${options["--output"]} for ${manifest.version}: ` +
        Object.keys(manifest.platforms).join(", "),
    );
  } else {
    process.stdout.write(text);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`Updater manifest not written: ${error.message}`);
    process.exitCode = 1;
  }
}
