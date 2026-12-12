import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildUpdaterManifest,
  readProductName,
  serializeManifest,
} from "./Build-UpdaterManifest.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
// The latest.json tauri-action 0.6.2 published for v2.1.0.
const reference = JSON.parse(
  fs.readFileSync(path.join(here, "fixtures/latest-v2.1.0.json"), "utf8"),
);

// Every file attached to the v2.1.0 release except latest.json and SHA256SUMS.
const v210Assets = [
  "landrop-android-arm64-release.apk",
  "LanDrop_2.1.0_aarch64.dmg",
  "LanDrop_2.1.0_amd64.AppImage",
  "LanDrop_2.1.0_amd64.AppImage.sig",
  "LanDrop_2.1.0_amd64.deb",
  "LanDrop_2.1.0_amd64.deb.sig",
  "LanDrop_2.1.0_x64-setup.exe",
  "LanDrop_2.1.0_x64-setup.exe.sig",
  "LanDrop_2.1.0_x64.dmg",
  "LanDrop_aarch64.app.tar.gz",
  "LanDrop_aarch64.app.tar.gz.sig",
  "LanDrop_x64.app.tar.gz",
  "LanDrop_x64.app.tar.gz.sig",
];

// The .sig files hold exactly the signature strings of the reference manifest.
const v210Signatures = new Map(
  Object.values(reference.platforms).map(({ url, signature }) => [
    `${decodeURIComponent(url.slice(url.lastIndexOf("/") + 1))}.sig`,
    signature,
  ]),
);

function build(overrides = {}) {
  return buildUpdaterManifest({
    tag: "v2.1.0",
    repository: "designer9999/LanDrop",
    productName: "LanDrop",
    notes: `${reference.notes}\n`,
    pubDate: reference.pub_date,
    assetNames: v210Assets,
    readSignature: (name) => v210Signatures.get(name),
    ...overrides,
  });
}

test("rebuilds the published v2.1.0 manifest from the v2.1.0 asset list", () => {
  // Same keys, key order, URLs, signatures, notes and layout.
  assert.equal(serializeManifest(build()), JSON.stringify(reference, null, 2));
  assert.deepEqual(Object.keys(build().platforms), [
    "windows-x86_64",
    "windows-x86_64-nsis",
    "darwin-x86_64",
    "darwin-x86_64-app",
    "darwin-aarch64",
    "darwin-aarch64-app",
    "linux-x86_64",
    "linux-x86_64-appimage",
    "linux-x86_64-deb",
  ]);
});

test("the command line reads a downloaded release directory", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "landrop-manifest-"));
  try {
    const assets = path.join(dir, "assets");
    fs.mkdirSync(assets);
    for (const name of v210Assets) {
      fs.writeFileSync(path.join(assets, name), v210Signatures.get(name) ?? "bundle");
    }
    // Left behind by an earlier attempt; both must be ignored and replaced.
    fs.writeFileSync(path.join(assets, "latest.json"), "{}");
    fs.writeFileSync(path.join(assets, "SHA256SUMS"), "stale");
    fs.writeFileSync(path.join(dir, "notes.md"), `${reference.notes}\n`);
    const output = path.join(dir, "latest.json");

    execFileSync(
      process.execPath,
      [
        path.join(here, "Build-UpdaterManifest.mjs"),
        ...["--assets", assets, "--tag", "v2.1.0", "--notes", path.join(dir, "notes.md")],
        ...["--repository", "designer9999/LanDrop", "--output", output],
      ],
      { stdio: "pipe" },
    );

    const written = JSON.parse(fs.readFileSync(output, "utf8"));
    assert.match(written.pub_date, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const { androidSha256, ...desktop } = written;
    assert.equal(androidSha256, createHash("sha256").update("bundle").digest("hex"));
    assert.deepEqual({ ...desktop, pub_date: reference.pub_date }, reference);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the asset names use the configured product name", () => {
  assert.equal(readProductName(root), "LanDrop");
});

test("refuses a missing bundle or signature", () => {
  for (const missing of ["LanDrop_x64.app.tar.gz", "LanDrop_2.1.0_amd64.deb.sig"]) {
    assert.throws(
      () => build({ assetNames: v210Assets.filter((name) => name !== missing) }),
      new RegExp(missing.replaceAll(".", "\\.")),
    );
  }
});

test("refuses bundles of another version", () => {
  const stale = v210Assets.map((name) => name.replace("_2.1.0_x64-setup", "_2.0.9_x64-setup"));
  assert.throws(() => build({ assetNames: stale }), /LanDrop_2\.1\.0_x64-setup\.exe/);
});

test("refuses a signed asset that has no updater entry", () => {
  assert.throws(
    () => build({ assetNames: [...v210Assets, "LanDrop-2.1.0-1.x86_64.rpm.sig"] }),
    /no updater entry: LanDrop-2\.1\.0-1\.x86_64\.rpm\.sig/,
  );
});

test("refuses a signature file that is not a Tauri signature", () => {
  for (const bad of ["", "not base64!", Buffer.from("hello").toString("base64")]) {
    assert.throws(
      () =>
        build({
          readSignature: (name) =>
            name === "LanDrop_aarch64.app.tar.gz.sig" ? bad : v210Signatures.get(name),
        }),
      /LanDrop_aarch64\.app\.tar\.gz\.sig/,
    );
  }
});

test("refuses signatures for a different version or without a signed version", () => {
  for (const replacement of ["version:2.0.0", ""]) {
    const readSignature = (name) => {
      const decoded = Buffer.from(v210Signatures.get(name), "base64").toString("utf8");
      return Buffer.from(decoded.replace("version:2.1.0", replacement)).toString("base64");
    };
    assert.throws(() => build({ readSignature }), /missing the signed version/);
  }
});

test("refuses tags, repositories and notes it cannot publish", () => {
  for (const tag of ["2.1.0", "v2.1", "v2.1.0-beta.1"]) {
    assert.throws(() => build({ tag }), /vMAJOR\.MINOR\.PATCH/);
  }
  assert.throws(() => build({ repository: "LanDrop" }), /OWNER\/NAME/);
  assert.throws(() => build({ notes: " \n" }), /notes are empty/);
  assert.throws(() => build({ pubDate: "yesterday" }), /publication date/);
});

test("the release workflow builds latest.json here, not in tauri-action", () => {
  // Parallel uploads would each rewrite latest.json and lose entries.
  const action = fs.readFileSync(
    path.join(root, ".github/actions/package-desktop/action.yml"),
    "utf8",
  );
  assert.match(action, /^ {8}includeUpdaterJson: false$/m);
  const workflow = fs.readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8");
  assert.match(workflow, /node scripts\/Build-UpdaterManifest\.mjs/);
});
