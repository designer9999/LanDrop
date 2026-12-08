# Contributing to LanDrop

LanDrop is a Tauri 2 application: a Rust backend in `src-tauri/`, a Svelte 5 and
TypeScript frontend in `src/`, and a Tauri-generated Android project in
`src-tauri/gen/android/`. This file covers the toolchain, how to run and verify a
change, and where things live. Releasing is described in
[docs/release/process.md](docs/release/process.md).

## Toolchain

Tool versions are pinned in the files below, and the workflows read them from there
instead of repeating the numbers. To move to a new release, change the pin. Node.js and
pnpm are each named twice in `package.json` and `.nvmrc`; a test keeps those in step.

| Tool | Release line | Exact version pinned in |
| --- | --- | --- |
| Node.js | 26 LTS | `.nvmrc`, and `devEngines.runtime` in `package.json` |
| pnpm | 12 | `packageManager`, and `devEngines.packageManager`, in `package.json` |
| Rust | 1.100, with `clippy` and `rustfmt` | `rust-toolchain.toml` |
| Tauri | 2.13 | `package.json` and `src-tauri/Cargo.toml` |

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

On Windows, double-click `start.bat` or run it from a terminal. It puts the rustup
shims first on `PATH`, installs the locked dependencies with the pinned pnpm and starts
the desktop app in development mode.

On any platform:

```bash
pnpm install --frozen-lockfile
pnpm desktop:dev
```

The Vite development server uses port 1430. An installed LanDrop owns TCP port 29171,
so a development build started beside it cannot receive until the installed app is
closed from its tray menu.

## Verify a change

Run these before opening a pull request. CI runs the same commands on Windows, macOS
and Linux.

```bash
pnpm verify
node --test "scripts/*.test.mjs"
pnpm audit --audit-level=high

cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets --all-features -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked --all-targets --all-features
```

- `pnpm verify` runs `pnpm check` (svelte-check), `pnpm lint` (ESLint),
  `pnpm format:check` (Prettier), `pnpm test` (Vitest) and `pnpm build`.
- The `scripts/*.test.mjs` tests guard the release scripts and repository invariants:
  one version across the manifests, release notes whose links resolve, the Android
  launcher icons, and the 16 KB Android build flags.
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

CI rehearses release packaging the same way on Windows, macOS and Ubuntu 22.04.

Android arm64 APK, unsigned. This needs JDK 17, Android SDK platform 36 and NDK r27,
with `NDK_HOME` pointing at the NDK:

```bash
pnpm tauri android build --target aarch64 --apk -- --locked --config "$PWD/src-tauri/.cargo/config.toml"
```

Run it from the repository root. Gradle starts a second Tauri CLI process from the
package root, where Cargo does not find `src-tauri/.cargo/config.toml`; the explicit
absolute `--config` applies the 16 KB page-size linker flags to both compilations. A
successful compile is not enough: the packaged APK must pass the ELF check in
`scripts/Verify-AndroidElfAlignment.mjs`, and the release also checks
`zipalign -c -P 16`. CI runs this build, Android lint, the JVM unit tests and the ELF
check on every push; see [docs/release/process.md](docs/release/process.md).

## Where things live

| Path | Contents |
| --- | --- |
| `src/` | Svelte frontend |
| `src-tauri/src/` | Rust backend |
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
| `docs/releases/` | One `vX.Y.Z.md` per tagged release, and `verification/` records | Notes for a published release are not rewritten. A test rejects any other file name |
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
