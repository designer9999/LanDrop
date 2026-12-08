# Backlog

The one live list of open work. An item leaves this list when it is done; it is not
copied into audits or release notes. Each line names where the item came from.
Historical context is in the [archive](archive/README.md).

Seeded on 2026-12-08 from the "Not verified / remaining work" section of the
[October 2026 audit](archive/technical-audit-2026-10.md) and brought up to date at the
end of the [December 2026 modernization](design/2026-12-08-modernization-plan.md).

## Security

- **Transport encryption and device pairing.** The top open item. The protocol is
  plaintext and peers are not cryptographically identified. It needs its own reviewed
  design (pairing, authenticated transport) and was explicitly out of scope for the
  December 2026 program. (October audit, P1; July audit; December 2026 plan.)
- **UUID spoofing.** Any host on the LAN or tailnet can claim another device's UUID
  and send as that device. An inbound claim can no longer displace a discovered route,
  but the messages are still shown under the claimed name. Needs authenticated
  identity. (December 2026 backend audit.)
- **Slow-drip slot holding.** The stall rule drops a file body below 64 KiB per
  60 seconds, but a host sending just above that can still hold its eight transfer
  slots, and four cooperating addresses can hold all 32. Bounding this per device
  rather than per address needs authenticated identity. (December 2026 backend audit.)
- **`core:event:deny-emit`.** The default capability grants `core:event:default`,
  which lets a script in the webview emit events; the interface only listens. Denying
  emit would stop a compromised page from faking backend events. The demo emits
  through a mocked IPC and is unaffected. (December 2026 review.)
- Receiver approval before an incoming transfer is written. (SECURITY.md; July audit.)
- End-to-end integrity digest for transferred files, and resume of interrupted
  transfers. (July audit.)
- Windows Authenticode signing and macOS notarisation are not configured; only Tauri
  updater signatures exist. (README.)

## Verification gaps

Nothing of the December 2026 program could be verified on these; each needs a run
and a record under `docs/releases/verification/`.

- **Two physical devices.** Exchanges between current, 2.0.x and 1.8.x versions,
  voice notes to older peers, the sender queue against a real receiver, and
  capability discovery over mDNS have been run between emulators and simulated peers
  only. (October audit; 2.0.0 verification; December 2026 plan.)
- **A physical Android phone.** Physical phones, native arm64 devices and 16 KB-page
  devices. The `connectedDevice` service and its **Stop** action, microphone
  permission and recording, system bars, backup exclusion, the Gradle 9 / AGP 9 build
  and the R8-optimised release have been compiled, linted and unit-tested only.
  (2.0.0 verification; December 2026 Android commit.)
- **Android background receive after Back on Android 11 and older,** where Back
  finishes the activity and only the service is left. (December 2026 Android commit.)
- **macOS and Linux.** Installers are built by CI and have not been exercised by hand;
  voice capture through WebKit and the macOS microphone prompt are untested.
  (2.0.0 verification; December 2026 voice-note commit.)
- **Tailscale between real machines**, including coexistence with Mullvad on Windows,
  and **Tailscale on phones** (2.0.1), which has no verification record.
  (October audit; 1.8.0, 2.0.0 and 2.0.1 records.)
- **Installed Windows notifications:** no recorded acceptance run for toast display,
  Notification Center persistence and activation from a stopped app.
  ([Windows notifications](architecture/windows-notifications.md).)
- **Tailscale route churn.** An audit suspected that a tailnet route change
  invalidates more routes than the affected one. Unverified, and deliberately not
  changed: the owner reports Tailscale working and asked for the Tailscale code to
  stay as it is. (December 2026 backend audit and plan.)

## Product and robustness

- **Voice drafts across restarts.** A recording left as a draft is kept in memory
  only and is lost when the app quits (its file is deleted at the next start); text
  drafts are not saved either. (December 2026 voice-note commit.)
- **Paging from the database.** The interface loads the whole history at startup and
  renders a window of it, which measured well at 50,000 messages. If conversations
  grow past what that comfortably holds, page from the database instead (by
  `peer_id`, `ts` and `seq`, which the `messages_peer_ts_seq` index covers). (December
  2026 history commits.)
- **Pasted media on desktop** lives in the cache and is pruned after 90 days or
  beyond 1 GiB, after which the sender's own bubble shows it as unavailable. A paste
  could get a durable history copy like an Android pick. ([Storage](architecture/storage.md).)
- LAN admission and the fallback subnet scan assume a /24 network. (October audit.)
- Finalising a received file is not atomic against other programs: an in-process lock
  serialises the choice of the final name, but the name is chosen and then renamed in
  two steps. Noted in September, not re-examined since. (October audit.)
- Android stages a picked file by reading it whole into memory before sending, up to
  the 512 MiB request limit. ([Android](architecture/android.md).)

## Platform and toolchain

- **targetSdk 37** needs the `ACCESS_LOCAL_NETWORK` runtime permission flow before
  LanDrop can target it; the Tauri 2.13 template already targets 37.
  ([Android](architecture/android.md); December 2026 Android commit.)
- **TypeScript 7** is held back at 6.0 until svelte-check and typescript-eslint
  support it. (October audit; December 2026 plan.)
- **`tauri-action` v1, the `windows` crate 0.101 and walkdir 3** are held back by
  upstream blockers: desktop packaging stays on `tauri-action` 0.6.2, Tauri
  requires `windows` 0.62, and walkdir stays on 2.x. (December 2026 plan.)
- **Icon-font subsetting.** The full variable Material Symbols font adds about 5 MB
  to the bundle (5.4 MB, was 0.6 MB for the fill-only font). Subsetting to the icons
  in use would recover most of it. (December 2026 icon-font commit.)

## Release pipeline

- **R8 mapping archiving.** Release APKs are optimised by R8 and keep line numbers,
  but the `mapping.txt` of a release is not archived, so its stack traces cannot be
  decoded later. ([Android](architecture/android.md).)
- **Sign in a separate job.** The updater key is exposed only to the packaging
  command, but compilation and signing still share one runner, so a dependency that
  tampered with files while compiling could act during signing. A signing job that
  receives only finished bundles would close this.
  ([Release process](release/process.md).)
- The macOS Intel cross-build, updater signing, upload and publication first run when
  a tag is pushed; CI rehearses everything before them. The parallel release builds,
  the `latest.json` assembly in `publish-release` and `release-rerun.yml` have not run
  on GitHub yet; the first tag after them is their first run.
  ([Release process](release/process.md).)
- The Linux release is built on the `ubuntu-22.04` runner image to keep the glibc 2.35
  floor. GitHub retires its oldest image after a new LTS image arrives; moving to the
  next image raises the minimum glibc and must be stated in the release notes.
  ([Release process](release/process.md).)
