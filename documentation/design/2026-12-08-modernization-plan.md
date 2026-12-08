# LanDrop modernization program — design and plan (December 2026)

Date: 2026-12-08. Owner direction: re-examine everything, restructure where needed,
put everything on the latest versions, derive every design value from the Material 3
documentation, then add voice notes. The owner delegated all product and design
decisions for this pass and asked not to be consulted.

Evidence base: five read-only audits run on 2026-12-08 against `016a3f7` (2.0.1) —
Rust backend, Svelte frontend, Material compliance, dependencies, and
Android/CI/docs — plus a green baseline on native Windows (fmt, clippy, 95 Rust
tests; svelte-check, ESLint, Prettier, 127 Vitest tests).

## Goal

A clean, professional, Material 3 Expressive messenger for trusted devices: correct
under hostile LAN input, fast with large histories, consistent in every visual
value, and structured so that each unit has one purpose.

## Decisions taken on the owner's behalf

| Topic | Decision | Reason |
| --- | --- | --- |
| Wire compatibility | 2.0.x and 1.8.x peers keep working. New behaviour is an optional field or capability-gated | The compatibility question went unanswered; breaking shipped installs is not reversible |
| Package manager | pnpm (native Windows), `package-lock.json` removed | Machine convention and the owner's own `packageManager` edit |
| Node | 26 LTS | LTS since 2026-10-28 and what the owner's machine runs |
| Held back | TypeScript 6.0.x, `windows` 0.62, `walkdir` 2.x, `tauri-action` 0.6.x | Upstream blockers recorded in the dependency audit |
| Material source | `C:\Users\konoba\Downloads\M3-Design` (captured 2026-11-03) | Owner's single source of truth. The older in-repo digest contradicts it and is retired |
| Type context | Variable-font set (Roboto Flex): tracking 0, emphasized label/title weight 600 | Matches the font the app ships |
| Motion | Expressive spring scheme for components; easing + duration for enter/exit transitions | As the docs prescribe for each |
| History storage | SQLite owned by the Rust backend, one row per message | Removes the 2,000-message cap and whole-history rewrites |
| Encryption and pairing | Not in this pass | Needs its own reviewed protocol design; remains the top open item |
| Git | Local branch `modernize/2026-12`, local commits only | Nothing is pushed or released without the owner |

## Global constraints

- Every pnpm, cargo and tauri command runs on native Windows. No WSL toolchain runs in this tree.
- Existing frames stay byte-identical when new fields are unset (existing tests enforce this).
- Command names, argument names, event names and payload shapes stay stable unless one task changes both sides together.
- Persisted user data is never destroyed by a migration: the old file is kept as a backup.
- No raw duration, easing, font size, radius or colour literal in components; values come from generated tokens. A test enforces it.
- All checks are green at every commit: `cargo fmt --check`, `cargo clippy -D warnings`, `cargo test`; `pnpm check`, `lint`, `format:check`, `test`, `build`.
- Bug fixes are test-first wherever the logic is testable without a device.

## Review focus

Inputs the tests are least likely to cover and that would hurt a user most:

1. A peer sends pathological text (1 MiB of `)` after a URL, 100,000-entry batches, endless `text` frames). The UI must stay responsive and memory bounded.
2. A read error on `device_id.txt`, `app-state.json` or the history database at startup. Identity and history must survive; the app must not overwrite what it failed to read.
3. Quit, crash or network change in the middle of a multi-gigabyte receive. No orphaned part file; the sender sees a clear failure.
4. Two sends in flight at once on Android. Neither may delete the other's staged files.
5. A 2.0.x or 1.8.x peer receives a voice note, and a voice-capable peer receives audio with no voice metadata. Both must degrade to something usable.

## Phases

Each phase ends with the full check suite and a local commit. Lanes that touch
disjoint directories run in parallel.

### Phase 1 — Foundation (sequential; shared manifests)

1. Security lockfile updates: `serde_json`, `url`, `cookie`, `tauri-plugin-updater` 2.14.1; remove the `zip` audit exception; refresh npm transitive `cross-spawn`.
2. pnpm migration: `pnpm-lock.yaml`, `pnpm-workspace.yaml` (`allowBuilds`), Tauri hooks, `verify` script, `start.bat` replacing `dev.bat`, `BuildTask.kt`, CI and release workflows, README.
3. Node 26 (`.nvmrc`, `engines`, `@types/node`).
4. Frontend dependency updates; Prettier and its Svelte plugin in a separate reformat commit; `ts.config` → `defineConfig`.
5. Tauri 2.13 with all plugins, crate and npm sides together.
6. Rust 1.100.1, edition 2024, `mdns-sd` 0.22, `netdev` 0.48, stricter lints.

### Phase 2 — Backend (lane A: `src-tauri/src`)

- A1 Bug fixes, test-first: connection-slot exhaustion (per-IP cap, session deadline), identity reset on read error, bind failure reported as healthy, orphaned part files (drop guard and startup sweep), per-send staging directories, ack honesty for `ack`-capable peers, tailnet route invalidation limited to the affected route, stale `local_ip` after network change, full /24 sweep on every failed send, thumbnail decode limits and bounded concurrency, body-size check before materialising, error text leaking local paths, text limit versus frame limit, unbounded peer map and event fan-out, mDNS alias sanitising.
- A2 Cross-cutting types: `AppError` (thiserror; serialises as its message so the frontend contract holds), typed event payload structs with one emit helper each, one `ReceiveSettings` struct under one lock, structured logging, lints (`string_slice`, `indexing_slicing`, `let_underscore_must_use`).
- A3 Split `discovery.rs`: `discovery/{registry,mdns,lan_scan,route_monitor,netif,sweep}.rs`, `discovery/tailnet/*`, `session/inbound.rs`.
- A4 Split `transfer.rs`: `wire/{frame,conn,probe}.rs`, `session/{outbound,progress}.rs`, `receive/{part_file,routing}.rs`; `media/*`, `platform/*`; `commands/*` become thin wrappers; `lib.rs` wiring only.

### Phase 3 — Frontend logic (lane B: `src/`, scripts only, no restyling)

- B1 Bug fixes, test-first: quadratic URL trim, edit while offline, state load failure followed by autosave, snackbar timer and layering, pasted video named `.png`, Android content-URI media leak, stale per-peer folder copy, forget-device leaving messages, clear-chat without confirmation, filter-clear scroll logic, hotkey registered on every keystroke, dialog confirm live during exit, `color-scheme` not updated, Roboto Mono family name, extension-list parity with Rust.
- B2 Structure: `AppState` split into devices, messages, drafts, read markers, settings and logs; `bridge.ts` split into `platform/*`; controller split into outbox, inbox, progress tracker and notifier with tests; `App.svelte` reduced to layout (`bootstrap`, `autosave`, `hotkeys`, `update-poller`); dead code removed.

### Phase E — Android, CI, scripts, docs (lane E; parallel with 2 and 3)

- E1 Android: foreground-service restart, export-worker lifecycle, dead `getThumbnail`, capability scope reduced, MIME lookup through the platform map with audio types, backup rules, dead resources, microphone permissions. Toolchain port to the Tauri 2.13 template (Gradle 9, AGP 9, Kotlin 2.2) only if a local build verifies it.
- E2 CI and release: Android compiled in CI, version equality checked in CI, updater key scoped to the signing step, single-incident recovery path removed, action updates except `tauri-action`, duplicated pins reduced.
- E3 Docs and hygiene: `documentation/` → `docs/` with architecture, guides, release, releases, archive; stale documents rewritten or archived; line endings, `.editorconfig`, `.gitattributes`, stale ignore files.

### Phase 4 — Message store (after 2 and 3)

`store/history.rs` (rusqlite, bundled): `messages(id, peer_id, ts, body)`.
Commands `history_load`, `history_apply(upserts, deletes)`. The frontend persists
the identity diff between the previous and next message arrays. One-time import
from `app-state.json`, which is kept as a backup. Typed error objects
(`{ code, message }`) cross the bridge in the same coordinated change.

### Phase 5 — Design system (after 3; parallel with 4)

- D1 `src/design/tokens.ts` holds the Material tables verbatim with their source file; `tokens.css` is generated from it and pinned by a test. Tailwind `@theme` maps onto the tokens; composite utilities pair curve with duration. Primitives rebuilt to spec: Button, IconButton, TextField, Dialog, Menu, Snackbar, Switch, Slider, Card, plus Overlay, LoadingIndicator, Progress, Badge.
- D2 Feature components migrated and split (message parts, composer parts, settings sections, title bar, drawer); accessibility fixes (focus trapping, keyboard access to attachments, 48 px targets, names and states).
- D3 Token lint at zero violations; browser preview with a mocked bridge for visual checks.

### Phase 6 — Voice notes (after 2–5)

- Record with `MediaRecorder`, choosing the first supported of AAC in MP4 (`.m4a`) and Opus in WebM (`.weba`). Peaks sampled while recording give a 48-bar waveform.
- Protocol: optional `voice { duration_ms, waveform }` on `batch`; capability `voice1` is informational. Older peers receive an ordinary audio file.
- Backend: `save_voice_note` (raw body) into app data `voice/`; receive routes a voice batch there instead of Downloads; audio extensions join the media scope.
- Frontend: recorder state outside the composer, mic button in the send slot, recording bar (timer, live waveform, discard, send), inline player (play/pause, seekable waveform, speed), one playback at a time, chime muted while recording or playing. Leaving the conversation or backgrounding the app turns the recording into a draft attachment.
- Platform: Android `RECORD_AUDIO` and `MODIFY_AUDIO_SETTINGS`; macOS `NSMicrophoneUsageDescription`; the mic button is hidden where capture is unavailable.

### Phase 7 — Review and record

Whole-branch review, full verification, updated README and architecture docs, and
an honest list of what could not be verified on this machine (two physical
devices, macOS, Linux, a physical Android phone).
