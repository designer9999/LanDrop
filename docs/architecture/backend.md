# Backend

A map of `src-tauri/src/` for a new contributor: where things live and how a send and
a receive move through it. The backend is one Rust crate (edition 2024) on Tauri 2 and
Tokio. What crosses to the interface is in
[protocol.md](protocol.md#command-and-event-contract); the interface's side is in
[frontend.md](frontend.md); files on disk are in [storage.md](storage.md).

## Layout

| Path | Holds |
| --- | --- |
| `lib.rs` | Wiring only: plugins, the Android file-helper plugin, the microphone permission handler, the command list |
| `app/` | Startup (`setup`): identity, the history database, the LAN service, cache maintenance, the Android notification channel; the tray and the window (desktop) |
| `commands/` | The `#[tauri::command]` functions, thin wrappers grouped by area: `lan`, `files`, `media`, `history`, `system`, `notifications`; `ipc_body.rs` reads raw request bodies |
| `service.rs` | `LanService`: starts and stops discovery runs, the send entry points, cancellation by message ID, the sender queue, Android staging, receive settings, the alias |
| `discovery/` | Finding peers and routes: `registry` (the one owner of the peer map, which emits the peer events), `mdns`, `lan_scan`, `route_monitor`, `sweep`, `netif`, `resolve` (a route for a send) and `tailnet/` (Tailscale) |
| `wire/` | `secure` handles TLS 1.3, device keys and first-use bindings. `conn` handles encrypted I/O and timeouts, `frame` handles encoding and validation, and `probe` handles discovery. |
| `session/` | Sessions: `inbound` (listener and dispatch), `admission` (session pools), `unit` (the one unit of a session), `ack`, `outbound` (sending a unit), `queue` (sender queue), `progress` |
| `receive/` | File bodies (`files`, with the stall rule), `part_file` (guard, final rename, startup sweep), `routing` (destination folder, escape checks, free space) |
| `media/` | `scope` (asset-protocol allowlist), `thumbnails`, `preview`, `store` (staging, history copies, pasted media), `voice`, `content_uri` |
| `store/` | `history` (the SQLite message store) and its owner, `History` |
| `platform/` | `paths` (name sanitising, atomic writes), `shell`, `clipboard`, and `windows/` (Explorer selection, firewall rules, toasts) |
| `identity.rs`, `settings.rs` | The device UUID and alias; receive-folder settings under one lock |
| `events.rs` | One typed payload and one emit helper per event; tests pin every payload's JSON |
| `error.rs` | `AppError` and its stable codes |
| `notifications.rs` | Native notifications and their activation queue |
| `logging.rs` | `tracing` to stderr; the in-app log is the separate `lan_log` event |

## Conventions

- **Errors.** Every fallible function returns `Result<_, AppError>`. A variant names
  what a caller can tell apart; its display text is what the user reads. A command
  rejects with `{ code, message }`, and codes are never renamed or reused. Wrap an
  error with `.context("…")` to say which step failed; the code stays the cause's.
- **Events.** Emit through the helpers in `events.rs`, never with ad-hoc JSON. Events
  whose delivery decides an acknowledgement (`lan_text_received`, `lan_chat_event`,
  `lan_files_received`) return the emit result to the caller.
- **Blocking work.** File-system and SQLite work runs on the blocking pool, never on
  the async workers.
- **Peer input.** Lints forbid slicing strings and indexing buffers by numbers a peer
  chose (`string_slice`, `indexing_slicing`), discarding a `Result` without a reason
  (`let_underscore_must_use`) and `pub` beyond the crate (`unreachable_pub`). Where a
  bound holds by construction, an `#[expect]` says why.
- **Tailscale.** `discovery/tailnet/` changes only for a bug with evidence; the owner
  reports it working and asked for it to stay as it is.
- **Tests** live beside the code (`#[cfg(test)]`), with shared helpers in
  `test_support.rs`. Wire tests run real TCP pairs on loopback.

## Startup

`app::setup` loads the device identity, registers the `History` owner and, on the
blocking pool, opens the database and deletes voice notes from earlier runs that no
stored message names; it creates `LanService` (which sweeps stale part files from
every receive root), empties the send cache, prunes the thumbnail and paste
caches in the background, and installs the tray on desktop. The interface then calls
`start_lan_service`, which binds TCP 29171 and starts a discovery run: mDNS, the
session acceptor, the LAN scan, Tailscale discovery and the route monitor, sharing
the peer registry. **Rescan** (`refresh_lan_discovery`) stops the run and starts a new
one; admission counts and the sender queue belong to the service and survive it.

## A send

```text
lan_send_files ─▶ commands::lan ─▶ LanService::send_files
   ─▶ register the message ID for cancellation
   ─▶ session::queue: wait for one of the peer's four batch slots
   ─▶ walk the paths, total the bytes            (blocking pool)
   ─▶ discovery::resolve: a verified connection  (hint, LAN, Tailscale, fallback, /24 sweep; 20 s)
   ─▶ session::outbound: batch, dir/file + bytes, done   ─▶ lan_transfer_progress
   ─▶ session::ack: wait for ack                 ─▶ SendOutcome, or AppError { code }
```

Texts and chat events take the same path without the queue; a chat event first checks
the peer's `chat2` capability.

## A receive

```text
accept ─▶ session::admission: pending slot (64 total, 8 per address)
   ─▶ address check (current LAN or accepted tailnet)
   ─▶ discovery preface (answer and close) or encrypted transfer
   ─▶ TLS 1.3, UUID and key checks, first encrypted frame
   ─▶ transfer slot (32 total, 8 per address) ─▶ registry: fallback route for the sender
   ─▶ session::unit: text | chat | batch
        batch ─▶ receive::files: part file, stall rule, rename ─▶ lan_transfer_progress
   ─▶ events: lan_text_received / lan_chat_event / lan_files_received
   ─▶ session::ack: ack only once the event was delivered
```

For a batch that carries voice metadata and announces one file, `session::unit` hands
`receive::files` the app's `voice/` folder, and the file is stored there when it
qualifies as a voice note. On Android the unit also raises the system notification.

## Message history

`store::History` owns one SQLite connection behind a lock and runs every call on the
blocking pool. The `history_*` commands load and apply changes in one transaction. A
damaged database (or one written by a newer schema) is deleted with its sidecar files
and created again, empty, and the next load says so once; any other open failure is
reported to every call for the session and nothing is deleted or created in its place.
