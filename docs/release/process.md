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

3. **Green CI and Release rehearsal on `main`** for the commit you will tag. The
   rehearsal starts by itself after a merge and takes up to a quarter of an hour. It
   does not when only documentation changed, such as the release notes: then the run of
   the last commit before that counts. A macOS job that "was not acquired by Runner"
   found no free machine at GitHub and says nothing about the code: use **Re-run failed
   jobs**. Run the commands in [CONTRIBUTING.md](../../CONTRIBUTING.md) locally first.

4. **Tag and push** an annotated tag on that commit:

   ```bash
   git tag -a v2.0.1 -m "LanDrop v2.0.1"
   git push origin v2.0.1
   ```

   Only stable `vMAJOR.MINOR.PATCH` tags are accepted, and the tagged commit must be
   reachable from `main`.

## What the workflow does

```text
verify -> prepare-release -+-> build-desktop: Windows        -+-> publish-release
                           +-> build-desktop: macOS (arm64)  -+
                           +-> build-desktop: macOS (x64)    -+
                           +-> build-desktop: Linux          -+
                           +-> build-android (optional)      -+
```

| Job | What it does |
| --- | --- |
| `verify` | Checks that the tag is on `main`, that tag and manifest versions agree and that the release notes render. Then runs the full frontend and Rust verification and both dependency audits. It runs on the ARM Linux runner whose Rust cache CI saves on `main`; the tests on each platform have run in the release rehearsal |
| `prepare-release` | Creates a draft release with the rendered notes |
| `build-desktop` | One job per target, all at the same time: Windows, macOS arm64, macOS x64 and Linux. Each compiles, bundles, signs its updater bundle and uploads its bundles and `.sig` files to the draft. None of them writes `latest.json`. Both macOS jobs run on the arm64 `macos-latest` image; the x64 build cross-compiles there |
| `build-android` | Builds, checks, signs and uploads the arm64 APK, next to the desktop builds. Runs only when the repository variable `ENABLE_ANDROID_RELEASE` is exactly `true` |
| `publish-release` | Requires every desktop job to have succeeded and the Android job to have succeeded or been skipped, and does not run after the run was cancelled. Checks that every expected asset exists, builds `latest.json` from the uploaded bundles and signatures, checks again that each entry points at the uploaded file and carries its signature, uploads `latest.json` and `SHA256SUMS`, and only then publishes the draft |

A release takes about 15 to 20 minutes: about 3 to verify, 10 to 12 for the slowest
build and 1 to publish. Waiting for a macOS runner comes on top; GitHub has warned
that macOS arm64 runners may queue longer because of capacity.

Nothing is public until `publish-release` finishes. A failed run leaves an unpublished
draft. If the failure was transient, use **Re-run failed jobs** on the workflow run: it
repeats only the jobs that failed, then `publish-release`. Do not use **Re-run all
jobs**: the Android upload refuses to replace an APK that is already attached.

### `latest.json`

LanDrop downloads `latest.json` from the latest release. tauri-action
can write it, but each upload reads the copy on the release, adds its own platforms
and replaces it, so builds that upload at the same time would lose each other's
entries. That is why the builds used to run one after another. Now tauri-action only
uploads (`includeUpdaterJson: false` in `.github/actions/package-desktop`), and
`publish-release` runs `scripts/Build-UpdaterManifest.mjs` once, after every build has
finished. The script:

- lists each updater bundle under the keys tauri-action 0.6.2 used:
  `windows-x86_64` and `windows-x86_64-nsis` (the NSIS installer), `darwin-x86_64` and
  `darwin-x86_64-app`, `darwin-aarch64` and `darwin-aarch64-app` (the `.app.tar.gz`
  archives), `linux-x86_64` and `linux-x86_64-appimage` (the AppImage) and
  `linux-x86_64-deb`;
- copies each signature from the bundle's `.sig` file and checks that it is a minisign
  signature;
- takes the version from the tag, the notes from the rendered release notes and the
  download URLs from the tag and the asset names;
- fails when a bundle or signature is missing, and when a `.sig` file belongs to a
  bundle it has no entry for, rather than leaving that platform out.

Each desktop signature must name the announced version in its trusted comment.
When the release includes the arm64 APK, the command adds its SHA-256 digest
as `androidSha256` outside `platforms`. Android verifies the installed signer
independently before staging the update. Desktop clients ignore this extra field.

The desktop test (`scripts/Build-UpdaterManifest.test.mjs`) builds the manifest from the
v2.1.0 asset list and requires it to equal the `latest.json` tauri-action published for
v2.1.0, kept in `scripts/fixtures/latest-v2.1.0.json`. Adding a bundle target or moving
to tauri-action 1.x means changing the script's table, that fixture and the asset
checks in `publish-release` together.

### When a runner does not appear

GitHub cancels a job that no hosted runner picks up within 15 minutes, with the
annotation "The job was not acquired by Runner of type hosted even after multiple
attempts", and the run fails. The first attempt of v2.1.0 lost its macOS arm64 job this
way. `timeout-minutes` cannot help, because it counts only from the moment a job
starts, and a job inside the run cannot re-run it, because GitHub re-runs only
completed runs.

[`release-rerun.yml`](../../.github/workflows/release-rerun.yml) handles this. It
starts when a Release run completes and, through the REST API with its own
`GITHUB_TOKEN` (`actions: write`), re-runs the failed jobs once, only if:

- the run concluded `failure` (a run someone cancelled concludes `cancelled` and is
  left alone);
- it was the run's first attempt;
- every job that did not succeed or was skipped was cancelled without ever getting a
  runner and without running a step (`scripts/Find-StarvedJobs.mjs`, tested with the
  job list of the v2.1.0 run);
- nobody has re-run the run in the meantime.

The re-run repeats only the jobs that never started, then `publish-release`; jobs that
succeeded keep their uploads. It does not act on a second attempt, on a job that ran
and failed, or on a run that was cancelled, and leaves a notice in its own run saying
so. In those cases, or when GitHub has not given up on a queued job yet, inspect the
run and use **Re-run failed jobs** yourself. To stop a release, cancel the run: it is
then neither published nor re-run automatically.

`release-rerun.yml` runs from the default branch, so it takes effect once it is on
`main`. If the `release` environment requires reviewers, the re-run jobs wait for
approval again.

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

The Android job and the release rehearsal share the same build steps (see below). On top
of them the release:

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
`llvm-readelf` and requires 16 KB `LOAD` alignment. A `GNU_RELRO` range must end
on a 16 KB boundary or occupy a dedicated mapping with no other writable data
on the protected pages. For the latter, the checker compares the virtual start,
file range and memory extent, accounting for zero padding to the next 4 KB
boundary. This handles the AndroidX libraries described by the
[Android alignment guide, example 4](https://developer.android.com/guide/practices/page-sizes).
`zipalign -c -P 16` checks the archive. A test keeps the `--config` argument from being dropped.

## What has run before a tag exists

The workflows share composite actions under `.github/actions/`, so most of a release
has run before it is tagged, in two workflows. [CI](../../.github/workflows/ci.yml) is
what a pull request waits for and stays under three minutes. The
[release rehearsal](../../.github/workflows/rehearsal.yml) takes up to a quarter of an
hour and runs after a merge to `main`, on pull requests that change the packaging, the
Android project or the Rust dependencies, once a week, and when it is started by hand.

| Part of the release | Run by |
| --- | --- |
| Frontend and Rust verification, both audits, version agreement, release-notes rendering | CI. It compiles Rust on Linux for ARM and runs the tests there and on Windows; the rehearsal repeats them on Windows, macOS and Linux x64 with the compiler each release is built with |
| Android: toolchain setup, unsigned APK build, lint, JVM unit tests, ELF 16 KB check | The rehearsal, with the same action the release uses; CI runs Clippy for the Android target |
| Desktop: compile and bundle on Windows, macOS (arm64) and Ubuntu 22.04 | The rehearsal, unsigned (`tauri bundle --no-sign`); CI makes the Windows installer and the `.deb` with a quick compiler profile |
| macOS Intel cross-build | No |
| Building `latest.json` | The script's tests compare it with the published v2.1.0 manifest |
| Deciding whether to re-run a run that lost a job to runner starvation | The script's tests use the job list of the v2.1.0 run; the re-run itself is not exercised |
| Updater signing, upload, asset validation, checksums, publication | No |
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
`publish-release` and `scripts/Build-UpdaterManifest.mjs` expect by exact name. `cargo-audit` is pinned to 0.22.2 in both
workflows.

## Related

- [Android signing](android-signing.md): secrets, the release certificate and key custody
- [Icons](icons.md): regenerating application icons
- [Release notes](../releases/) and [verification records](../releases/verification/)
