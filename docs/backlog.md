# Backlog

The one live list of open work. An item leaves this list when it is done; it is not
copied into audits or release notes. Each line names where the item came from.
Historical context is in the [archive](archive/README.md).

Seeded on 2026-12-08 from the "Not verified / remaining work" section of the
[October 2026 audit](archive/technical-audit-2026-10.md). Three items from that
section are already closed and are not listed: the Android 2.0 build and emulator pass
(done for 2.0.0), the `zip` advisory exception in `.cargo/audit.toml` (removed with
`tauri-plugin-updater` 2.14.1), and the npm/pnpm mismatch (the project is on pnpm).

## Security

- **Transport encryption and device authentication.** The top open item. The protocol
  is plaintext and peers are not cryptographically identified. It needs its own
  reviewed design (pairing, authenticated transport) and is explicitly out of scope
  for the December 2026 program. (October audit, P1; July audit.)
- Receiver approval before an incoming transfer is written. (SECURITY.md; July audit.)
- End-to-end integrity digest for transferred files, and resume of interrupted
  transfers. (July audit, carried in the README until December 2026.)
- Windows Authenticode signing and macOS notarisation are not configured; only Tauri
  updater signatures exist. (README.)

## Verification gaps

- **Two physical devices.** 2.0 to 2.0 and 2.0 to 1.8 exchanges, and capability
  discovery over mDNS, have been run between two Android emulators and against a
  simulated peer, not between two real machines. (October audit; 2.0.0 verification.)
- **Tailscale between real machines**, including coexistence with Mullvad on Windows.
  (October audit; 1.8.0 and 2.0.0 verification.)
- **Tailscale on phones (2.0.1)** has no verification record. (2.0.1 release notes;
  no record under `docs/releases/verification/`.)
- **Android on real hardware:** physical phones, native arm64 devices and 16 KB-page
  devices. Testing so far is emulator-only. (2.0.0 verification.)
- **macOS and Linux installers** are built by CI and have not been exercised by hand.
  (2.0.0 verification.)
- **Installed Windows notifications:** no recorded acceptance run for toast display,
  Notification Center persistence and activation from a stopped app.
  ([Windows notifications](architecture/windows-notifications.md).)
- The 5-second acknowledgement-timeout path has no automated test. (October audit.)

## Robustness

- The thumbnail cache is never pruned. (October audit.)
- LAN admission and the fallback subnet scan assume a /24 network. (October audit.)
- Finalising a received file is not atomic against other programs: an in-process lock
  serialises the choice of the final name, but the name is chosen and then renamed in
  two steps. Noted in September, not re-examined since. (October audit.)
- Android stages a picked file by reading it whole into memory before sending.
  ([Android](architecture/android.md).)

## Toolchain

- **TypeScript 7** is held back at 6.0 until the Svelte checker and typescript-eslint
  support it. (October audit; December 2026 plan.)
- **Android Gradle 9 / AGP 9 / Kotlin 2.2.** The generated project is still on the
  older toolchain; the port is attempted in the December 2026 program only if a local
  build verifies it. Remove this line when it lands. (October audit; December 2026
  plan.)
- Also held back by upstream blockers: `windows` 0.62, `walkdir` 2.x and
  `tauri-action` 0.6.x. (December 2026 plan.)

## Release pipeline

- **Sign in a separate job.** The updater key is now exposed only to the packaging
  command, but compilation and signing still share one runner, so a dependency that
  tampered with files while compiling could act during signing. A signing job that
  receives only finished bundles would close this.
  ([Release process](release/process.md).)
- The macOS Intel cross-build, updater signing, upload and publication first run when
  a tag is pushed; CI rehearses everything before them.
  ([Release process](release/process.md).)
- The Linux release is built on the `ubuntu-22.04` runner image to keep the glibc 2.35
  floor. GitHub retires its oldest image after a new LTS image arrives; moving to the
  next image raises the minimum glibc and must be stated in the release notes.
  ([Release process](release/process.md).)

## Modernization program (December 2026)

Filled in at the end of the program.
