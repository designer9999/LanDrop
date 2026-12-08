# Archive

Historical records, kept for context. They are **not maintained**: each describes the
project at the date it was written and may contradict the current code, the current
documentation, or each other. Do not treat anything here as a statement about how
LanDrop works today. Current documentation is under [architecture](../architecture/),
[guides](../guides/) and [release](../release/); open work is in the
[backlog](../backlog.md).

Only two kinds of change are made to these files: link targets are repaired when
documents move, and a clearly marked correction is added where a record contradicts
another record. Links that pointed at source files were turned into plain path names,
because the source tree has since been reorganised; those paths name files as they
were at the time.

| File | Date | What it is | Superseded by |
| --- | --- | --- | --- |
| [technical-audit-2026-07.md](technical-audit-2026-07.md) | 2026-07-29 | First full audit: the Android signing-key incident, the unauthenticated plaintext protocol, modernization roadmap | Later audits; [SECURITY.md](../../SECURITY.md) for the incident; [backlog](../backlog.md) for what is still open |
| [technical-audit-2026-09.md](technical-audit-2026-09.md) | 2026-09 (sources accessed 09-11) | Architecture, dependencies, UX and Tailscale audit for 1.7 | The October audit; its Windows polling design was withdrawn after the incident below |
| [tailscale-incident-2026-09.md](tailscale-incident-2026-09.md) | 2026-09-11 | Record of the 1.7.0 Windows Tailscale polling regression and its containment | [Tailscale discovery](../architecture/tailscale-discovery.md) (the server-free design shipped in 1.8.0) |
| [tailscale-discovery-design.md](tailscale-discovery-design.md) | 2026-09-11, rejected 09-18 | Research for a directory-based Tailscale discovery design that the owner rejected | [Tailscale discovery](../architecture/tailscale-discovery.md) |
| [windows-experience-research.md](windows-experience-research.md) | 2026-09-11 | Research half of the Windows notification, updater and identity work; implementation sections removed | [Windows notifications](../architecture/windows-notifications.md) |
| [compact-ui-restoration.md](compact-ui-restoration.md) | 2026-09-11 | Note on restoring the compact top bar in the unreleased 1.7.0 build | The 2.0 interface; [UI conventions](../architecture/ui-conventions.md) |
| [performance-audit-2026-09.md](performance-audit-2026-09.md) | 2026-09-11 | Windows performance measurements of the 1.7.1 build (formerly `PERFORMANCE_AUDIT.md` at the repository root) | Several findings were addressed in 2.0; see the performance rows of the October audit. Not re-measured since |
| [icon-production.md](icon-production.md) | 2026-09-18 | Production review for the orange speed-folder icon | [Icons](../release/icons.md) and [assets/branding](../../assets/branding/README.md) |
| [technical-audit-2026-10.md](technical-audit-2026-10.md) | 2026-10 | Audit and disposition for the 2.0 rewrite; carries one correction note about Android | The [December 2026 modernization plan](../design/2026-12-08-modernization-plan.md); [backlog](../backlog.md) |

## Untagged release notes

Notes and verification written for builds that were never tagged. Notes for tagged
releases live in [../releases](../releases/).

| File | What it is |
| --- | --- |
| [untagged-releases/v1.7.0.md](untagged-releases/v1.7.0.md) | 1.7.0, a local build; its Windows Tailscale discovery caused the September incident |
| [untagged-releases/v1.7.1.md](untagged-releases/v1.7.1.md) | 1.7.1, the safety patch that disabled that discovery; not tagged |
| [untagged-releases/verification-2026-09-18.md](untagged-releases/verification-2026-09-18.md) | Release-preparation checks for 1.7.1 |
| [untagged-releases/v1.8.0-beta.2.md](untagged-releases/v1.8.0-beta.2.md) | Pre-release record for the server-free Windows discovery that shipped as 1.8.0 |
