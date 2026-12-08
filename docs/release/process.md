# Release process

A release is made by pushing a version tag. The
[release workflow](../../.github/workflows/release.yml) builds, signs and publishes; no
artifact is built or uploaded by hand. This document describes what to prepare, what
the workflow does, and which parts are exercised before a tag exists.

## Before tagging

1. **One version everywhere.** `package.json`, `src-tauri/Cargo.toml` and
   `src-tauri/tauri.conf.json` carry the same `MAJOR.MINOR.PATCH`, and
   `src-tauri/Cargo.lock` records it for the app crate (run any `cargo` command after
   editing `Cargo.toml`). CI fails on a mismatch:

   ```bash
   node scripts/Verify-ManifestVersions.mjs
   ```

2. **Release notes** at `docs/releases/vMAJOR.MINOR.PATCH.md`. They are published as the
   GitHub release body and are also shown inside the app, as plain text, under
   **Release notes** on the update screen. Write them so they read well both ways.
   - Link to other files in the repository with ordinary relative links. The workflow
     rewrites them to absolute links pinned to the tag, and fails if a link points to a
     file that does not exist.
   - Keep the rendered notes under 24,000 bytes.
   - Preview the result:

     ```bash
     node scripts/Format-ReleaseNotes.mjs --tag v2.0.1 --repository designer9999/LanDrop
     ```

   Verification records for a release go in `docs/releases/verification/`.

3. **Green CI on `main`** for the commit you will tag. Run the commands in
   [CONTRIBUTING.md](../../CONTRIBUTING.md) locally first.

4. **Tag and push** an annotated tag on that commit:

   ```bash
   git tag -a v2.0.1 -m "LanDrop v2.0.1"
   git push origin v2.0.1
   ```

   Only stable `vMAJOR.MINOR.PATCH` tags are accepted, and the tagged commit must be
   reachable from `main`.

## What the workflow does

```text
verify -> prepare-release -> build-windows -> build-macos -> build-linux
       -> build-android (optional) -> publish-release
```

| Job | What it does |
| --- | --- |
| `verify` | Checks that the tag is on `main`, that tag and manifest versions agree and that the release notes render. Then runs the full frontend and Rust verification and both dependency audits |
| `prepare-release` | Creates a draft release with the rendered notes |
| `build-windows`, `build-macos` (arm64, then x64), `build-linux` | Compile, bundle, sign the updater artifacts and upload them to the draft. They run one after another because each reads and rewrites `latest.json` on the draft |
| `build-android` | Builds, checks, signs and uploads the arm64 APK. Runs only when the repository variable `ENABLE_ANDROID_RELEASE` is exactly `true` |
| `publish-release` | Requires every desktop job to have succeeded and the Android job to have succeeded or been skipped. Checks that every expected asset exists and that each `latest.json` entry points at the uploaded file and carries its signature, uploads `SHA256SUMS`, and only then publishes the draft |

Nothing is public until `publish-release` finishes. A failed run leaves an unpublished
draft. If the failure was transient, use **Re-run failed jobs** on the workflow run;
the Android upload refuses to replace an APK that is already attached.

The Linux build runs on Ubuntu 22.04 so that the AppImage and `.deb` work on glibc
2.35 and newer.

### Updater key

`TAURI_SIGNING_PRIVATE_KEY` signs the files the desktop app downloads when it updates,
so it is the most sensitive secret in the pipeline. Each desktop job compiles first
with no secret in the environment (`tauri build --no-bundle`), then exposes the key
only to the packaging command (`tauri bundle`), and uploads with a step that has only
the GitHub token. The frontend build, Cargo build scripts and procedural macros
therefore never run with the key in their environment.

What remains: the key is readable by pnpm, the Tauri CLI and the packaging tools the
CLI downloads and runs. Compilation and signing also share one runner, so a dependency
that tampered with files on disk while compiling could still act during signing.
Closing that gap needs a separate signing job and is listed in the
[backlog](../backlog.md).

### Android

The Android job and CI share the same build steps (see below). On top of them the
release:

- refuses to start unless all five signing secrets are present and the expected
  certificate is not the revoked one;
- checks, before building, that the keystore's certificate matches
  `ANDROID_EXPECTED_CERT_SHA256` and that the Android identifier is
  `io.github.designer9999.landrop` while the desktop identifier is still
  `com.landrop.app`;
- checks the unsigned APK's package name, `versionName`, `versionCode`
  (`major * 1000000 + minor * 1000 + patch`), minimum SDK 24, target SDK 36, the single
  `arm64-v8a` ABI and that it is not debuggable;
- aligns with `zipalign -P 16`, signs with `apksigner`, and verifies the alignment, a
  single signer, the signer's certificate and that the metadata did not change.

The keystore exists on disk only inside the two steps that need it. Secrets and local
key custody are described in [Android signing](android-signing.md).

#### 16 KB page size

Android requires native libraries that load on devices with 16 KB memory pages. NDK
r27 needs explicit linker flags for that; they are in `src-tauri/.cargo/config.toml`
for the `aarch64-linux-android` target. Gradle starts a second Tauri CLI process from
the package root, where Cargo does not find that file, so the build command passes it
explicitly:

```bash
pnpm tauri android build --target aarch64 --apk --ci -- --locked --config "$PWD/src-tauri/.cargo/config.toml"
```

Two gates check the result rather than trusting the flags:
`scripts/Verify-AndroidElfAlignment.mjs` reads every packaged arm64 library with
`llvm-readelf` and requires 16 KB `LOAD` alignment and an aligned `GNU_RELRO` end, and
`zipalign -c -P 16` checks the archive. A test keeps the `--config` argument from being
dropped.

## What CI already exercises

The workflows share composite actions under `.github/actions/`, so most of a release
has run on every push before a tag exists.

| Part of the release | Run by CI on every push |
| --- | --- |
| Frontend and Rust verification, both audits, version agreement, release-notes rendering | Yes |
| Android: toolchain setup, unsigned APK build, lint, JVM unit tests, ELF 16 KB check | Yes, the same action the release uses; CI also runs Clippy for the Android target |
| Desktop: compile and bundle on Windows, macOS (arm64) and Ubuntu 22.04 | Yes, unsigned (`tauri bundle --no-sign`) |
| macOS Intel cross-build | No |
| Updater signing, upload, `latest.json`, asset validation, checksums, publication | No |
| Android signing, signature and metadata checks, upload | No |

## Repository setup the workflow relies on

The workflow needs:

- a GitHub environment named `release`; the desktop, Android and publish jobs run in it;
- the updater and Android secrets stored as **environment** secrets of `release`, not
  as repository secrets (the list is in [Android signing](android-signing.md));
- the repository variable `ENABLE_ANDROID_RELEASE` set to `true` to include the APK.

Two protections are recommended and are settings of the repository, not of this
source tree, so check them there rather than assuming them: required reviewers on the
`release` environment, which makes each of those jobs wait for approval, and a ruleset
that restricts who can create or move `v*` tags.

## Tool versions

Workflows do not repeat tool versions. To change one, edit its single source.

| Tool | Source |
| --- | --- |
| Node.js | `.nvmrc` |
| pnpm | `packageManager` in `package.json` |
| Rust | `rust-toolchain.toml` |
| JDK, Android Build Tools, platform and NDK | `.github/actions/setup-android/action.yml` |
| Gradle, Android Gradle Plugin, Kotlin | `src-tauri/gen/android/`, following Tauri's template |
| GitHub Actions | Pinned by commit in the workflows and composite actions; Dependabot proposes updates |

`tauri-apps/tauri-action` stays on 0.6.x: version 1 renames the updater assets that
`publish-release` checks by exact name. `cargo-audit` is pinned to 0.22.2 in both
workflows.

## Related

- [Android signing](android-signing.md): secrets, the release certificate and key custody
- [Icons](icons.md): regenerating application icons
- [Release notes](../releases/) and [verification records](../releases/verification/)
