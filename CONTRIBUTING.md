# Contributing to LanDrop

LanDrop is a Tauri 2 application: a Rust backend in `src-tauri/`, a Svelte 5 and
TypeScript frontend in `src/`, and a Tauri-generated Android project in
`src-tauri/gen/android/`. This file covers the toolchain, how to run and verify a
change, the design-system rule, and where things live. Releasing is described in
[docs/release/process.md](docs/release/process.md). New to the code? Start with the
[frontend](docs/architecture/frontend.md) and [backend](docs/architecture/backend.md)
maps.

## Toolchain

Tool versions are pinned in the files below, and the workflows read them from there
instead of repeating the numbers. To move to a new release, change the pin. Node.js and
pnpm are each named twice, in `package.json` and `.nvmrc`; a test keeps those in step.

| Tool | Release line | Exact version pinned in |
| --- | --- | --- |
| Node.js | 26 LTS | `.nvmrc`, and `devEngines.runtime` in `package.json` |
| pnpm | 12 | `packageManager`, and `devEngines.packageManager`, in `package.json` |
| Rust | 1.100, with `clippy` and `rustfmt`; the crate uses edition 2024 | `rust-toolchain.toml` (edition in `src-tauri/Cargo.toml`) |
| Tauri | 2.13 | `package.json` and `src-tauri/Cargo.toml` |
| Android (only for the APK) | JDK 17 or later, SDK platform 36, NDK r27 | `.github/actions/setup-android` |
| Gradle / Android Gradle Plugin / Kotlin | 9.9 / 9.5 / 2.2 | `src-tauri/gen/android/` (wrapper and `build.gradle.kts`) |

You also need the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for
your operating system. `rustup` reads `rust-toolchain.toml` and installs the pinned
release the first time `cargo` runs in this folder. pnpm downloads the pinned Node.js
for scripts if the Node.js on your `PATH` is a different release.

pnpm is the only supported package manager. `pnpm-lock.yaml` is the lockfile; do not
add `package-lock.json` or `yarn.lock`.

On Windows, use native Windows Node.js, pnpm and Rust, not WSL. `tauri dev` started
from WSL builds a Linux application, and two dependency trees in one folder corrupt
each other.

## Run the app

On Windows, double-click `start.bat` in the repository root or run it from a terminal.
It is the Windows development launcher: it puts the rustup shims first on `PATH`,
installs the locked dependencies with the pinned pnpm and starts the desktop app in
development mode.

On any platform:

```bash
pnpm install --frozen-lockfile
pnpm desktop:dev
```

The Vite development server uses port 1430 and fails rather than move to another port
if 1430 is taken. An installed LanDrop owns TCP port 29171, so a development build
started beside it cannot receive until the installed app is closed from its tray menu.

### Development-only pages

`pnpm dev` starts only the Vite server, without the desktop shell. Two pages run there
in a browser and are left out of production builds:

- **`http://localhost:1430/?gallery`** — every design-system primitive in every
  variant, size and state. Parameters: `scheme=light|dark` (default: the system's
  preference), `seed=<hex>` (without `#`), `variant=<id>` (for example `tonalSpot`).
- **`http://localhost:1430/?demo`** — the real app on a made-up backend with seeded
  conversations covering every message kind and state. Parameters, combined with `&`:

  | Parameter | Values |
  | --- | --- |
  | `screen` | `chat` (default), `empty`, `pick`, `welcome`, `nodevices`, `offline`, `error`, `settings` |
  | `peer` | `pixel`, `studio`, `anna`, `mira`, `thinkpad`, `nas`, `tablet` |
  | `open` | One or more, comma-separated, opened in order: `drawer`, `device`, `more`, `attach`, `menu`, `react`, `viewer`, `video`, `preview`, `search`, `starred`, `reply`, `edit`, `files`, `clear`, `delete`, `forget`, `drop`, `snackbar`, `jump`, `theme`, `about`, `log`, `play`, `record`, `voicedraft` |
  | `at` | `top`, `bottom`, or a message key from `src/dev/demo/seed.ts` |
  | `theme` | `dark` or `light` (default: the system's preference) |
  | `seed` | Seed colour as hex, without `#` |
  | `variant` | A scheme variant, for example `tonalSpot` |
  | `mica` | `0`–`100`: the translucent backdrop at that opacity |
  | `legacy` | No value: the shared transfer bar of a 1.8 peer |
  | `update` | `available` or `none`: what Settings → About finds |
  | `scene` | `large`: ten thousand older messages in the Pixel conversation |
  | `frame` | `compact` (520×720), `min` (420×550), `wide` (1100×760) or `<w>x<h>`: the app in a frame of that window size |

  For example `?demo&peer=anna&open=menu&theme=light&frame=min`. `open=record` needs a
  microphone; in Chrome a fake one is available with `--use-fake-device-for-media-stream`.
  The parameters are defined in `src/dev/demo/scene.ts`.

## Verify a change

Run these before opening a pull request.

```bash
pnpm verify
pnpm audit --audit-level=high

cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets --all-features -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked --all-targets --all-features
```

- `pnpm verify` runs `pnpm check` (svelte-check), `pnpm lint` (ESLint),
  `pnpm format:check` (Prettier), `pnpm test` (Vitest), `pnpm test:scripts` and
  `pnpm build`.
- `pnpm test:scripts` runs the `scripts/**/*.test.mjs` tests, which guard the release
  scripts and repository invariants: one version across the manifests, the Node.js and
  pnpm pins, release notes whose links resolve, the Android launcher icons, and the
  16 KB Android build flags.
- **CI** is what a pull request waits for, and is kept under three minutes. It runs the
  frontend checks, the page speed check, both dependency audits, Clippy for Linux,
  Windows and Android, and the Rust tests on Linux and Windows. Where it can, it
  compiles on Linux for ARM, whose runners are the fastest; the Windows tests are built
  there with the GNU toolchain and run on Windows. It also packages the Windows
  installer and the `.deb` with a quick compiler profile, unless the dependencies
  changed.
- **Release rehearsal** has the slow rest: packaging on every platform with the release
  profile, the Android APK with its checks, and the `cargo` commands on Windows, macOS
  and Linux x64 themselves. It runs after a merge, once a week, and on a pull request
  that changes the Rust dependencies, the packaging or the Android project. Start it by
  hand (**Actions → Release rehearsal → Run workflow**) for a change that could break
  macOS.
- Only runs on `main` save the Cargo caches; every other run restores them. A cache a
  pull request saves can be used by nothing else, and pushes the shared ones out.
- The Rust dependency audit needs `cargo-audit` 0.22.2:

  ```bash
  cargo install cargo-audit --version 0.22.2 --locked
  cargo audit --file src-tauri/Cargo.lock
  ```

In PowerShell, write `pnpm.cmd` instead of `pnpm` for any command that contains a bare
`--`, such as `pnpm.cmd tauri build -- --locked`. PowerShell's `pnpm.ps1` shim removes
the separator. `cmd.exe` and Git Bash pass it through.

## Build

Desktop installers for the current platform:

```bash
pnpm tauri build
```

The bundling step signs the updater artifacts and stops with an error if
`TAURI_SIGNING_PRIVATE_KEY` is not set. To build an installer locally without the key,
skip signing:

```bash
pnpm tauri build --no-sign
```

The release rehearsal packages the same way on Windows, macOS and Ubuntu 22.04.

Android arm64 APK, unsigned. This needs JDK 17 or later, Android SDK platform 36 and
NDK r27, with `NDK_HOME` pointing at the NDK. Gradle 9.9, the Android Gradle Plugin
9.5 and Kotlin 2.2 come with the generated project:

```bash
pnpm tauri android build --target aarch64 --apk -- --locked --config "$PWD/src-tauri/.cargo/config.toml"
```

Run it from the repository root. Gradle starts a second Tauri CLI process from the
package root, where Cargo does not find `src-tauri/.cargo/config.toml`; the explicit
absolute `--config` applies the 16 KB page-size linker flags to both compilations. A
successful compile is not enough: the packaged APK must pass the ELF check in
`scripts/Verify-AndroidElfAlignment.mjs`, and the release also checks
`zipalign -c -P 16`. The release rehearsal runs this build, Android lint, the JVM unit
tests and the ELF check; see [docs/release/process.md](docs/release/process.md). Android
specifics are in [docs/architecture/android.md](docs/architecture/android.md).

## Speed

A click shows what it opens, readable, within 100 ms; closing something counts as
opening what is behind it. Opening means drawing, so the work that makes a page is kept
to what is on screen: a conversation makes the messages in view first and the others
when those are painted, and controls that only show under the pointer are made when it
gets there. A page does not fade in, and a dialog, drawer or menu starts its motion
almost open.

`scripts/perf/Measure-ViewSpeed.mjs` clicks through the app in Chrome, with ten thousand
messages in one conversation, and times every page. It needs the optimised build of the
demo; the development server is several times slower than the app:

```bash
pnpm exec vite build --mode demo --outDir ../landrop-demo
node scripts/perf/Measure-ViewSpeed.mjs ../landrop-demo --budget 100
```

`--compare <folder>` runs a second build in turn with the first, which is how to tell a
change from a busy computer; `--cpu 4` slows the page down to a quarter. CI runs it on
every pull request.

## Design system

Every visual value comes from `src/lib/design/tokens.ts`: durations, easings and
springs, shapes, type, spacing, state layers, elevation, z-index and shadows. It holds
the Material 3 tables verbatim, the documented values that have no token name, and the
app's own tokens, each in its own part.

- After changing `tokens.ts`, run `pnpm tokens`. It regenerates
  `src/lib/design/tokens.css`, which is never edited by hand; a test fails when the
  two disagree.
- A test rejects raw values anywhere in `src/` outside the generated file: durations,
  easings, font sizes, weights and tracking, radii, colours, z-indexes, shadows and
  Tailwind arbitrary values for them. Use the tokens, the Tailwind classes mapped onto
  them and the composite utilities in `src/app.css`.
- The source of truth for Material values is the owner's offline copy of
  m3.material.io. A third test compares every Material value in `tokens.ts` with the
  page it names when that copy is present (set `M3_DOCS_DIR` if it is not at the
  default path), and is skipped otherwise.

Tokens, utilities, primitives, layers, motion and the accessibility rules are
described in [docs/architecture/ui-conventions.md](docs/architecture/ui-conventions.md).
Check visual changes with the [development-only pages](#development-only-pages).

## Where things live

| Path | Contents |
| --- | --- |
| `src/` | Svelte frontend; see the [frontend map](docs/architecture/frontend.md) |
| `src/lib/design/` | Design tokens, the `tokens.css` generator and the token tests |
| `src/dev/` | Development-only gallery and demo |
| `src-tauri/src/` | Rust backend; see the [backend map](docs/architecture/backend.md) |
| `src-tauri/gen/android/` | Android project. It follows Tauri's template; change its Gradle, Android Gradle Plugin and Kotlin versions together with Tauri, not one at a time |
| `scripts/` | Release checks (`*.mjs`, with tests) and Windows maintenance scripts (`*.ps1`) |
| `.github/workflows/` | CI and release workflows |
| `.github/actions/` | Composite actions shared by both workflows; action versions are pinned there by commit |
| `docs/` | Documentation, described below |

## Documentation

| Folder | Holds | Rule |
| --- | --- | --- |
| `docs/architecture/` | How the app works now | Must be true of the current code. Describe behaviour and name commands, events and frames rather than source files |
| `docs/guides/` | Instructions for people using LanDrop | Same |
| `docs/release/` | How a release is made, signed and branded | Same |
| `docs/releases/` | One `vX.Y.Z.md` per tagged release, and `verification/` records | The next release's notes are drafted here before it is tagged; notes for a published release are not rewritten. A test rejects any other file name |
| `docs/design/` | Dated design records | Not updated after the work lands |
| `docs/backlog.md` | The single list of open work | Remove an item when it is done |
| `docs/archive/` | Superseded audits and research | Historical; may contradict the code |

When a change alters behaviour that a document in `architecture/`, `guides/` or
`release/` describes, update that document in the same pull request.

## Conventions

- Line endings and indentation come from `.gitattributes` and `.editorconfig`: LF
  everywhere except `*.bat`, `*.cmd` and `*.ps1`, which are CRLF.
- Prettier formats the frontend, configuration and `scripts/*.mjs`. Markdown and
  `.github/` are excluded in `.prettierignore`.
- GitHub Actions are pinned by full commit SHA with the version in a trailing comment.
- Never commit a private key, keystore or `.env` file. See [SECURITY.md](SECURITY.md)
  for how to report a vulnerability.
