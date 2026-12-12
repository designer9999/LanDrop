# LanDrop

LanDrop is a messenger for your own devices. It sends text, files and folders directly
between devices on the same local network, or between devices on the same Tailscale
network, with no account, no cloud storage and no LanDrop server in between.

> [!IMPORTANT]
> Install LanDrop 3.0 or later on both devices for encrypted transfers. Versions
> through 2.2.0 use plaintext on LAN. See [Trust and security](#trust-and-security)
> before exchanging sensitive files.

## What it does

- Conversations between your devices: text, files and folders in one thread, with
  replies, edits, delete for everyone, reactions, delivery receipts and retry
- Voice notes: record, pause and send from the composer; they play inline with a
  waveform at 1x, 1.5x or 2x
- Paste screenshots, images, videos or copied files; captions travel with them
- Full-resolution image viewer with zoom, and streamed video
- Send as many files as you like at once: transfers to each device queue
  automatically, with progress and cancel for each
- History without a message limit, kept in a local database on each device and
  readable while the other device is offline
- Find devices by name, address or network. Search messages and file names, filter
  by star, and select several messages to star or delete
- Devices find each other automatically on the local network (mDNS)
- Works over an existing Tailscale network; the local network is preferred when both
  routes exist
- Android camera, recent photos and videos, and an album picker
- A receive folder per device, a tray icon and a global shortcut on desktop
- No telemetry, account, cloud storage or application relay

Device keys are exchanged automatically on the first transfer and checked on
every later connection. Both devices must support the encrypted protocol. Older
devices may still appear in discovery but cannot exchange files or messages
with this build.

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

Starting with 2.2.0, LanDrop checks GitHub on launch and every 24 hours while
running. It installs verified updates when idle, after recordings, pickers and
transfers finish. Desktop waits for drafts to clear and restarts after installing.
Starting with 3.0.1, Android saves drafts privately across in-app updates.
Use **Settings → About** to check manually or turn off automatic installation.

Tap **Update now** to download and install in one step. Android may ask you to
allow installations from LanDrop or confirm an update. If an earlier version
disables the button, save your work and clear drafts in all chats first.
**Download manually** opens the APK on GitHub. Earlier versions need one manual
upgrade to get these features.

Not every release is guaranteed to include an Android APK; check the release's assets.

## Quick start

1. Install and start LanDrop on two devices on the same network.
2. Each device appears in the other's device list once discovery finds it.
3. Select the device and send text, files or folders. Received files go to your
   receive folder (on Android, into the app until you choose **Save**).

Both devices need to be running LanDrop to send. Drafts stay in memory while a
device is offline. Send them when it reconnects. Quitting normally clears unsent drafts.

On desktop, use **Ctrl+K** to find a device, **Ctrl+O** to attach files in a chat,
**Ctrl+F** to search the current view and **Ctrl+,** for settings. Use Command on
macOS. Dropping files before choosing a device lets you review them in the
conversation you select. Press **Send** when ready.

On Windows, hover over a video to preview it silently. Move away to pause or
click to open the full player. A compact chat keeps the recipient and window
controls on one row. Open **⋮ → Settings** for app preferences.

On Android, tap the **camera** beside the microphone to take photos, record video
or pick recent media. Swipe across the strip, or swipe up and tap **Recents** to
switch albums. **Add** queues the selection for review. New captures stay inside
LanDrop unless you save them. The **+** button still opens the system file picker.

Use the **smiley** to insert an emoji. Send one on its own to animate it, then
tap it to replay. Right-click or long-press a message for quick reactions.
The arrow beside them opens the full set. Reactions animate when added.
Hover or focus a reaction to replay it. Tap your own reaction to remove it.

LanDrop listens on TCP port **29171**. On Windows, **Settings → Tailscale → Allow** adds
two firewall rules (TCP 29171 and UDP 5353 for discovery) after asking for permission once; on other systems allow that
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

- **New transfers use end-to-end encryption** over both LAN and Tailscale.
  Both apps remember the other device's key on first use. A changed key blocks
  transfers. An active impersonator at first contact could be remembered, so
  start on a trusted network. Incoming files are still saved automatically.
  Keep TCP 29171 off the public internet.
- Discovery names and device IDs remain public. Protect local messages,
  notification previews and downloaded files with your device's security.
- **Desktop builds are not signed by the operating-system vendors.** Windows
  Authenticode and Apple notarisation are not configured, so Windows and macOS may
  warn when you install. Updates are verified against LanDrop's own updater key, which
  is not a substitute for either.
- **Android uses the identity `io.github.designer9999.landrop`** since 1.8.2. The
  signing key of the older Android app was exposed in this repository's history and
  must never be trusted again. The current app installs separately from that older app
  and does not import its history. Android testing has been done on emulators only.

Details, the reporting process and the signing-incident record are in
[SECURITY.md](SECURITY.md). Open work is tracked in
the [backlog](docs/backlog.md).

## Documentation

| Section | Contents |
| --- | --- |
| Guides | [Tailscale](docs/guides/tailscale.md), [network diagnostics](docs/guides/network-diagnostics.md) |
| Architecture | [Frontend](docs/architecture/frontend.md), [backend](docs/architecture/backend.md), [protocol](docs/architecture/protocol.md), [storage](docs/architecture/storage.md), [Tailscale discovery](docs/architecture/tailscale-discovery.md), [Android](docs/architecture/android.md), [Windows notifications](docs/architecture/windows-notifications.md), [UI conventions](docs/architecture/ui-conventions.md) |
| Releasing | [Process](docs/release/process.md), [Android signing](docs/release/android-signing.md), [icons](docs/release/icons.md) |
| Release notes | [docs/releases](docs/releases/), with [verification records](docs/releases/verification/) |
| Design records | [Interaction audit and sources](docs/design/2026-12-12-ux-audit.md), [2.0 chat redesign](docs/design/2026-10-24-chat-redesign.md), [December 2026 modernization plan](docs/design/2026-12-08-modernization-plan.md) |
| Open work | [Backlog](docs/backlog.md) |
| History | [Archive](docs/archive/README.md) of past audits and research |

## Building and contributing

LanDrop is a Tauri application: a Rust backend and a Svelte / TypeScript frontend.

| Part | Stack |
| --- | --- |
| Frontend | Svelte 5.60, TypeScript 6, Vite 8.4, Tailwind CSS 4.3, Material 3 design tokens |
| Backend | Rust 1.100 (edition 2024), Tauri 2.13, Tokio, SQLite through rusqlite |
| Tooling | pnpm 12, Node.js 26 |
| Android | Gradle 9.9, Android Gradle Plugin 9.5, Kotlin 2.2, target API 36 |

Toolchain pins, build and verification commands, and the release process are in
[CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
