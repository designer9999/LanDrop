# Signing secrets and Android key custody

No signing key belongs in this repository. This document lists the secrets the
[release workflow](../../.github/workflows/release.yml) reads, records the Android
release identity, and explains where the Android key is kept. The steps of a release
are in the [release process](process.md).

## Secrets

The workflow reads these GitHub Actions secrets:

| Secret | Purpose |
| --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | Private key that signs desktop updater artifacts |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Password of that key |
| `ANDROID_KEYSTORE_BASE64` | Base64-encoded Android release keystore |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `ANDROID_KEY_ALIAS` | Alias of the signing key in the keystore |
| `ANDROID_KEY_PASSWORD` | Password of the signing key |
| `ANDROID_EXPECTED_CERT_SHA256` | SHA-256 fingerprint the signer certificate must have |

Store all of them as **environment secrets** of a GitHub environment named `release`,
and delete any repository-level copies. Protecting that environment with required
reviewers, and restricting who can create or move `v*` tags with a ruleset, are
repository settings; this document does not claim they are configured.

The Android job is skipped unless the repository variable `ENABLE_ANDROID_RELEASE` is
exactly `true`.

## The compromised key

An Android release keystore and its password were committed to this public repository
in the past. That key is compromised permanently, because it remains in Git history.
It must never be placed in these secrets. Its certificate fingerprint is written into
the release workflow and into `scripts/Android-Signing.ps1`, and both refuse to sign
or publish with it. The incident is recorded in [SECURITY.md](../../SECURITY.md) and in
the archived [July 2026 audit](../archive/technical-audit-2026-07.md).

## Release identity

On September 18, 2026 the owner approved a separate Android application,
`io.github.designer9999.landrop`, starting with version 1.8.2. The desktop identifier
remains `com.landrop.app`, so desktop updater trust and saved data are unaffected. The
Android app with the new identity installs beside the older Android app; it does not
replace it or import its history.

Release certificate SHA-256:

```text
ab80892384f01e61d3a1c6b9387f9c65111b46bccad383f254415c5f9e9c0c03
```

The workflow checks, before it builds and again after it signs, that the signer
certificate equals `ANDROID_EXPECTED_CERT_SHA256` and is not the compromised one. It
also checks the APK's package name, version, ABI and SDK levels; the full list is in
the [release process](process.md#android). An APK always needs a valid Android
signature, even when it is distributed on GitHub rather than through Google Play.

As recorded on September 18, 2026: the five Android secrets were configured in the
`release` environment, the three superseded repository-level Android secrets were
removed, and no desktop signing secret was changed.

## Local key custody

The private RSA-4096 key was generated with Java 21 `keytool` in a password-protected
PKCS#12 keystore outside this repository, under
`%LOCALAPPDATA%\LanDropRelease\Android\io.github.designer9999.landrop\signing`. The
directory's access-control list permits only the current Windows user and SYSTEM. The
randomly generated password is protected with Windows DPAPI for the current user, not
kept in a plaintext file.

`scripts/Android-Signing.ps1` manages that vault on Windows:

| Action | What it does |
| --- | --- |
| `-Action Initialize` | Creates the vault, the key and the exported certificate. It refuses to run if the vault already exists. Do not repeat it to make a different key: updates must be signed with the same key |
| `-Action Sign -Apk <file> -OutputApk <file>` | Signs one explicitly named APK. Before it decrypts the password it checks the source identities, the APK's package name, version, ABI and SDK levels, 16 KB ZIP alignment and the ELF 16 KB gate, and that the vault's certificate is the approved one. Afterwards it verifies the signature, the signer and the alignment, and that the APK metadata did not change. It never overwrites an existing output file |

The script expects Android Build Tools 36.0.0 and NDK r27 (27.0.12077973) in the local
Android SDK, and native Windows Node.js.

### Recovery responsibility

The DPAPI password file is tied to one Windows account. Copying it to another computer
is **not** a portable backup. GitHub secrets cannot be read back through the API.
Before reinstalling Windows or deleting that account, the owner must export the key
and password into a trusted encrypted backup or password manager. No independent
portable backup is claimed by this setup. Never put a decrypted password or keystore
into Git, chat, logs, APK assets or a repository `.env` file.

## References

- [Android app signing](https://developer.android.com/studio/publish/app-signing)
- [Java 21 keytool](https://docs.oracle.com/en/java/javase/21/docs/specs/man/keytool.html)
- [Windows DPAPI](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.protecteddata)
- [GitHub environment secrets](https://docs.github.com/en/rest/actions/secrets#create-or-update-an-environment-secret)
