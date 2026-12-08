# LanDrop

LanDrop is a messenger for your own devices. It sends text, files and folders directly
between devices on the same local network, or between devices on the same Tailscale
network, with no account, no cloud storage and no LanDrop server in between.

> [!IMPORTANT]
> LanDrop's transfer protocol is plaintext and does not cryptographically authenticate
> devices. Use it only on networks and with devices you trust. See
> [Trust and security](#trust-and-security).

## What it does

- Conversations between your devices: text, files and folders in one thread, with
  replies, edits, delete for everyone, reactions, delivery receipts and retry
- Paste screenshots, images, videos or copied files; captions travel with them
- Full-resolution image viewer with zoom, and streamed video
- Progress and cancel for each transfer
- Devices find each other automatically on the local network (mDNS)
- Works over an existing Tailscale network; the local network is preferred when both
  routes exist
- History stays readable while a device is offline
- A receive folder per device, plus tray icon, global shortcut and in-app updates on
  desktop
- No telemetry, account, cloud storage or application relay

Messenger features such as edit, delete and reactions need LanDrop 2.0 or later on
both devices. Devices running 1.8.x can still exchange text and files with 2.x.

## Download

Get builds from the [GitHub Releases page](https://github.com/designer9999/LanDrop/releases).
Each release includes a `SHA256SUMS` file for its assets.

| Platform | Release asset |
| --- | --- |
| Windows (x64) | `LanDrop_x.y.z_x64-setup.exe` |
| macOS (Apple Silicon) | `LanDrop_x.y.z_aarch64.dmg` |
| macOS (Intel) | `LanDrop_x.y.z_x64.dmg` |
| Linux (x64) | `.AppImage` or `.deb` |
| Android (arm64, Android 7.0 or later) | `landrop-android-arm64-release.apk` |

Desktop builds update themselves on request: **Settings → Check for updates** shows
what is available, and nothing installs until you choose **Update now**. Android has
no in-app updater; **Settings → Download latest Android APK** opens the download.

Not every release is guaranteed to include an Android APK; check the release's assets.

## Quick start

1. Install and start LanDrop on two devices on the same network.
2. Each device appears in the other's device list once discovery finds it.
3. Select the device and send text, files or folders. Received files go to your
   receive folder (on Android, into the app until you choose **Save**).

Both devices must be running LanDrop at the same time; there is no offline queue.
LanDrop listens on TCP port **29171**. On Windows, **Settings → Tailscale → Allow** adds
a firewall rule for it after asking for permission once; on other systems allow that
port on private networks if devices cannot see each other. The
[network diagnostics guide](docs/guides/network-diagnostics.md) helps when discovery
fails.

### Over Tailscale

1. Connect both devices to the same Tailscale network with the Tailscale app.
2. Allow TCP **29171** between them in your tailnet policy.
3. Start LanDrop on both. Desktops find each other automatically. A phone cannot list
   tailnet devices by itself: it shows a desktop once that desktop has reached it, and
   remembers it afterwards.

LanDrop needs no extra server, setup code or Tailscale API key. See the
[Tailscale guide](docs/guides/tailscale.md) for requirements, limits and
troubleshooting.

## Trust and security

- **The protocol is plaintext and unauthenticated.** Anyone on the same network can
  read a transfer or pretend to be a device, and a receiver does not ask before
  accepting a transfer. Tailscale encrypts its own tunnel; the local-network route is
  not encrypted. Do not expose port 29171 to the internet.
- **Desktop builds are not signed by the operating-system vendors.** Windows
  Authenticode and Apple notarisation are not configured, so Windows and macOS may
  warn when you install. Updates are verified against LanDrop's own updater key, which
  is not a substitute for either.
- **Android uses the identity `io.github.designer9999.landrop`** since 1.8.2. The
  signing key of the older Android app was exposed in this repository's history and
  must never be trusted again. The current app installs separately from that older app
  and does not import its history. Android testing has been done on emulators only.

Details, the reporting process and the signing-incident record are in
[SECURITY.md](SECURITY.md). Open work, including encryption and pairing, is tracked in
the [backlog](docs/backlog.md).

## Documentation

| Section | Contents |
| --- | --- |
| Guides | [Tailscale](docs/guides/tailscale.md), [network diagnostics](docs/guides/network-diagnostics.md) |
| Architecture | [Protocol](docs/architecture/protocol.md), [Tailscale discovery](docs/architecture/tailscale-discovery.md), [Android](docs/architecture/android.md), [Windows notifications](docs/architecture/windows-notifications.md), [UI conventions](docs/architecture/ui-conventions.md) |
| Releasing | [Process](docs/release/process.md), [Android signing](docs/release/android-signing.md), [icons](docs/release/icons.md) |
| Release notes | [docs/releases](docs/releases/), with [verification records](docs/releases/verification/) |
| Design records | [2.0 chat redesign](docs/design/2026-10-24-chat-redesign.md), [December 2026 modernization plan](docs/design/2026-12-08-modernization-plan.md) |
| Open work | [Backlog](docs/backlog.md) |
| History | [Archive](docs/archive/README.md) of past audits and research |

## Building and contributing

LanDrop is a Tauri 2 application: a Rust backend and a Svelte 5 / TypeScript frontend,
built with pnpm. Toolchain versions, build and verification commands, and the release
process are in [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
