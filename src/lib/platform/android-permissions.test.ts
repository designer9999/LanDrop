import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const tauriRoot = resolve(process.cwd(), "src-tauri");
const read = (path: string) => readFileSync(resolve(tauriRoot, path), "utf8");
const grants = [
  "file-helper:allow-open-file",
  "file-helper:allow-save-to-downloads",
  "file-helper:allow-get-file-name",
  "file-helper:allow-pick-media",
  "file-helper:allow-check-update",
  "file-helper:allow-update-settings",
  "file-helper:allow-download-update",
  "file-helper:allow-install-update",
];

describe("Android file-helper permission contract", () => {
  it("grants only attachment and self-update commands to the local Android main window", () => {
    const mobile = JSON.parse(read("capabilities/mobile.json"));
    expect(mobile.platforms).toEqual(["android"]);
    expect(mobile.windows).toEqual(["main"]);
    expect(mobile.remote).toBeUndefined();
    expect(mobile.local ?? true).toBe(true);
    expect(
      mobile.permissions.filter(
        (p: unknown) => typeof p === "string" && p.startsWith("file-helper:"),
      ),
    ).toEqual(grants);
    for (const file of readdirSync(resolve(tauriRoot, "capabilities"))) {
      if (file.endsWith(".json") && file !== "mobile.json") {
        expect(read(`capabilities/${file}`)).not.toContain("file-helper:");
      }
    }
  });

  it("grants the webview no fs plugin permission on any platform", () => {
    // fs:allow-read-file skips its scope check for URLs, so a content:// scope
    // still let the webview read any app file through a file:// URL. Picked
    // content URIs are read by the app's read_content_uri command instead.
    const identifier = (p: string | { identifier: string }) =>
      typeof p === "string" ? p : p.identifier;
    for (const file of readdirSync(resolve(tauriRoot, "capabilities"))) {
      if (!file.endsWith(".json")) continue;
      const capability = JSON.parse(read(`capabilities/${file}`));
      expect(
        capability.permissions.filter((p: string | { identifier: string }) =>
          identifier(p).startsWith("fs:"),
        ),
        file,
      ).toEqual([]);
    }
  });

  it("reads picked content URIs through a backend command that accepts nothing else", () => {
    const command = read("src/media/content_uri.rs");
    expect(command).toContain('url.scheme() != "content"');
    expect(command).toContain('"checkPickedUri"');
    expect(read("src/commands/files.rs")).toContain("async fn read_content_uri(");
    expect(read("src/lib.rs")).toContain("commands::read_content_uri,");
  });

  it("uses exact native command names without a wildcard or default grant", () => {
    const permissions = read("permissions/file-helper/attachments.toml");
    const rules = [
      ...permissions.matchAll(/identifier = "([^"]+)"[\s\S]*?commands\.allow = \["([^"]+)"\]/g),
    ].map((match) => [match[1], match[2]]);
    expect(rules).toEqual([
      ["allow-open-file", "openFile"],
      ["allow-save-to-downloads", "saveToDownloads"],
      ["allow-get-file-name", "getFileName"],
      ["allow-pick-media", "pickMedia"],
    ]);
    expect(permissions).not.toContain("[default]");
    expect(permissions).not.toContain("*");
    expect(permissions).not.toContain("getThumbnail");
    expect(permissions).not.toContain("saveDocumentResult");
    expect(permissions).not.toContain("mediaResult");
    expect(permissions).not.toContain("checkPickedUri");
  });

  it("exposes only the self-update steps and keeps installer results private", () => {
    const permissions = read("permissions/file-helper/updates.toml");
    const commands = [...permissions.matchAll(/commands\.allow = (\[.*\])/g)].flatMap((match) =>
      JSON.parse(match[1]),
    );
    expect(commands).toEqual([
      "checkUpdate",
      "allowUpdates",
      "downloadUpdate",
      "installUpdate",
      "saveUpdateDrafts",
      "loadUpdateDrafts",
      "clearUpdateDrafts",
    ]);
    expect(permissions).not.toContain("*");
    expect(read("gen/android/app/src/main/AndroidManifest.xml")).toMatch(
      /\.updates\.UpdateResult"[^>]*android:exported="false"/,
    );
  });

  it("keeps the camera private, optional and compatible with limited library access", () => {
    const manifest = read("gen/android/app/src/main/AndroidManifest.xml");
    expect(manifest).toMatch(/\.camera\.CameraActivity"[^>]*android:exported="false"/);
    expect(manifest).toMatch(/android.hardware.camera" android:required="false"/);
    expect(manifest).toContain("READ_MEDIA_VISUAL_USER_SELECTED");
    expect(manifest).toContain('READ_EXTERNAL_STORAGE" android:maxSdkVersion="32"');
    expect(manifest).not.toMatch(/WRITE_EXTERNAL_STORAGE|MANAGE_EXTERNAL_STORAGE/);
  });

  it("registers the inlined manifest that makes the native grants resolvable", () => {
    const build = read("build.rs");
    expect(build).toMatch(/\.plugin\(\s*"file-helper",\s*tauri_build::InlinedPlugin::new\(\)/);
    expect(build).not.toContain("AllowAllCommands");
  });
});
