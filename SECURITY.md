# Security policy

## Reporting a vulnerability

If this repository shows GitHub's **Report a vulnerability** button, use that private
reporting form. The maintainer should enable GitHub Private Vulnerability Reporting
in repository settings. Until it is enabled, open a minimal public issue asking the
maintainer to establish a private channel; do not include an exploit, private key,
sensitive file, or identifying network data in that issue.

Include:

- affected LanDrop version and operating system;
- reproducible steps or a minimal proof of concept;
- expected and observed behavior;
- realistic impact;
- any suggested mitigation.

## Current security boundaries

LanDrop is intended for trusted networks: your own local network, or your own
Tailscale network. In the current protocol:

- discovery records and device UUIDs are not cryptographic identities;
- file and text transfers are neither encrypted nor authenticated by LanDrop;
- receivers do not ask for approval before writing an incoming transfer;
- confidentiality and sender authenticity must not be assumed.

Tailscale encrypts and authenticates its own tunnel; that protection belongs to
Tailscale and applies only to the Tailscale route. Do not expose LanDrop's TCP port
(29171) directly to the internet. Firewall access should be limited to private
networks.

Desktop installers are not signed with Windows Authenticode or notarised by Apple.
Tauri updater signatures verify updates against LanDrop's updater key; they are not a
substitute for operating-system code signing.

## Android signing incident

An Android release keystore and its password were committed to the public repository.
That key is compromised permanently: removing the files from the current branch does
not remove them from Git history.

- Never trust an APK because Android accepts it as an update to the pre-1.8.2 LanDrop
  app (Android identity `com.landrop.app`). Anyone can sign such an update with the
  exposed key.
- The exposed key must never be used again, in CI secrets or anywhere else. The
  release workflow refuses to sign with its certificate.
- Verify a downloaded APK against the release's published checksums and the signing
  certificate fingerprint published in the document linked below.

Since version 1.8.2 (approved by the owner on September 18, 2026) Android builds use a
separate application identity, `io.github.designer9999.landrop`, signed with a fresh
private key that has never been in this repository. The new app installs beside an old
installation; it does not replace it or migrate its history. The certificate
fingerprint and the custody and recovery notes are in
[docs/release/android-signing.md](docs/release/android-signing.md).

The replacement identity was qualified on emulators only, at the owner's request; the
runs are recorded under
[docs/releases/verification](docs/releases/verification/v1.8.2-verification.md).
Physical-device coverage is not claimed.

The original incident analysis and response checklist are kept as a historical record
in the [July 2026 audit](docs/archive/technical-audit-2026-07.md).
