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

### Which builds encrypt transfers?

**Released versions up to and including 2.2.0 use plaintext.** Tailscale protects
traffic routed through [its tunnel](https://tailscale.com/docs/concepts/tailscale-encryption).
LanDrop prefers the local route when both exist. Installing Tailscale alone cannot
guarantee confidentiality on those versions.

**LanDrop 3.0.0 requires encryption on both devices.**
Every connection carrying user data uses [TLS 1.3](https://www.rfc-editor.org/rfc/rfc8446)
directly between the two apps. This includes filenames, file and folder contents,
messages, replies, voice notes, edits, deletions, reactions and receipts. Rustls
and AWS-LC handle the cryptography. Neither endpoint falls back to plaintext
when discovery, a transfer, a retry or a route change fails. Earlier installations
may still appear in discovery but cannot exchange content with this build.

- Each transfer has a fresh [X25519MLKEM768 key exchange](https://docs.rs/rustls/latest/rustls/crypto/aws_lc_rs/kx_group/static.X25519MLKEM768.html).
  AES-256-GCM or ChaCha20-Poly1305 protects the records. Early data and session
  resumption are disabled. Both endpoints prove possession of Ed25519 signing
  keys using [raw public keys](https://www.rfc-editor.org/rfc/rfc7250).
  The hybrid exchange protects session secrets. The signatures are classical.
- **Trust on first use** keeps setup automatic. The first encrypted transfer
  handshake for a device ID, incoming or outgoing, saves its public key. Later
  connections must present the same key, even on another route. Discovery cannot
  enroll a device. An active impersonator present at first contact could still
  be remembered instead of the intended device. Device names are public labels.
  Use trusted networks and restrict which devices can reach TCP 29171.
- **If a key changes**, transfers stop. Check the other device independently.
  A new address, ordinary app update or restart should not change the key.
  Only after confirming a legitimate replacement, use **Device settings → Forget
  this device** to remove the old binding. This also deletes its local chat,
  draft and settings. Clearing chat alone keeps the key. Never reset a binding
  just to bypass an unexpected warning.
- **Receiving is automatic.** A reachable new sender can initiate a first
  transfer. Encryption provides no guarantee that incoming files are safe to
  open. Never expose TCP 29171 directly to the internet.
- **Outside the encrypted channel**, discovery names, IDs, addresses, traffic
  size and timing can be visible. Device access, notifications, local chat
  history, cached media, files in Downloads and recipients' copies are outside
  the transfer encryption boundary. Protect your devices and backups.
- The native app keeps keys in a private directory. Windows protects its
  private key with [user-scoped DPAPI](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata).
  Unix uses owner-only permissions. Android uses private app storage with
  backups disabled. An unreadable key or damaged binding store blocks transfers.
  Never attach this directory to a report.

See the [wire protocol](docs/architecture/protocol.md#handshake) and
[storage reference](docs/architecture/storage.md#device-identity) for details.
This implementation has not undergone an independent cryptographic review.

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
