# LanDrop protocol

This is the maintained reference for how LanDrop devices find each other and exchange
messages and files: LAN discovery, the TCP wire protocol (version 2), the session
rules a listener enforces, and the command and event contract between the native
backend and the interface. It describes the behaviour of the current source. The
original 2.0 design is kept as a record in
[`../design/2026-10-24-chat-redesign.md`](../design/2026-10-24-chat-redesign.md);
Tailscale discovery has its own document,
[`tailscale-discovery.md`](tailscale-discovery.md). Where files end up on disk is in
[`storage.md`](storage.md).

> [!WARNING]
> The protocol is plaintext and unauthenticated. Device UUIDs are public identifiers,
> the address checks below are routing heuristics, and receivers do not ask before
> writing a file. Nothing here is a security boundary. See
> [What the protocol does not provide](#what-the-protocol-does-not-provide) and
> [`SECURITY.md`](../../SECURITY.md).

## Overview

- Every device has a random UUID, created on first launch and stored in the app data
  directory, an alias (the host name by default, at most 63 bytes, control characters
  removed) and a device type: `mobile` on Android, `desktop` everywhere else.
- Each device listens on TCP `0.0.0.0:29171` (IPv4 only) and advertises itself by
  mDNS as `_landrop._tcp.local.`.
- Sending is on demand. One TCP connection carries one unit — a text, a batch of
  files, a chat event or a probe — and is then closed. There are no persistent
  connections, keepalives or offline queue.
- Version 2 adds message IDs, acknowledgements, replies, edit/delete/react events and
  voice-note metadata as optional fields and capability-gated frames, so current,
  2.0.x and 1.8.x devices still exchange text and files.

## Discovery on the LAN

### Choosing the local address

LanDrop picks one local IPv4 address as "the LAN". Addresses in `192.168.0.0/16` are
preferred over `172.16.0.0/12`, then `10.0.0.0/8`, then anything else usable.
Loopback, link-local (`169.254.0.0/16`), multicast and the carrier-grade NAT range
`100.64.0.0/10` (used by Tailscale) are never chosen, and adapters whose name suggests
a VPN or virtual switch (Tailscale, WireGuard, Mullvad, Hyper-V, WSL, Docker, VMware,
VirtualBox, Bluetooth and similar) are heavily penalised.

A LAN peer is any IPv4 address whose first three octets equal the local address's.
With a local address of `192.168.0.98`, the LAN is treated as `192.168.0.0/24`
whatever the real netmask is. This is a known limitation, not a design goal.

### mDNS

The service instance is `LanDrop-<first 8 characters of the UUID>` on port `29171`,
with these TXT properties:

| Key | Value |
| --- | --- |
| `id` | device UUID |
| `alias` | user-visible name |
| `dtype` | `desktop` or `mobile` |
| `caps` | comma-separated capabilities, currently `ack,chat2,voice1` (absent on 1.8.x) |

The record carries the local address chosen when the service started. Every 5 seconds
the current local address is compared with the announced one; when it changed, the
record is registered again and a healer scan of the new network starts at once.
Changing the alias also re-registers the record. If no usable local address exists,
or the mDNS daemon cannot start, the device does not advertise but still listens; a
failed daemon or a closed browse is rebuilt after 5 seconds, doubling up to 60.

When a record resolves, LanDrop ignores it unless the port is `29171`, the `id` is a
valid UUID other than its own, and one of the advertised IPv4 addresses is on the
current LAN. The `alias` is sanitised like a local alias. mDNS is treated as a hint:
the device becomes visible only after a UUID probe to that address returns the
advertised UUID. At most 8 such probes run at once. mDNS removals are not acted on
directly; the route monitor below decides when a device is gone.

### Healer scan

Every 30 seconds, and at once when the local address changes, LanDrop probes every
other host address of the local `/24` on TCP `29171`, 16 at a time, with a 700 ms
budget per probe. The scan runs only when the local address is private (RFC 1918) or
link-local: on a public address the neighbours are strangers and would learn this
device's UUID. A probe is only the UUID handshake. A new UUID, or a known UUID at a
new address, is added to the device list. Because a UUID handshake carries no name,
the scan then asks a device whose capabilities are still unknown for its identity (see
[Probes](#probes)) to learn its alias, type and capabilities; until then it is shown as
`Device-<first 8 characters>`.

### Route monitor

Every 15 seconds each known address of each visible device is re-probed: a UUID probe
for LAN addresses, an identity probe for Tailscale addresses. An address that fails is
forgotten unless it was confirmed again after the check began. A device is removed
from the live list (`lan_peer_lost`) when it has no address left.

### One device, up to three routes

Devices are keyed by UUID. Each entry holds at most one LAN address and one Tailscale
address learned from discovery (a verified mDNS record, a scan, a tailnet probe or a
successful outgoing connection), and possibly one unverified fallback: the source
address of an inbound session that claimed the UUID. The fallback never replaces or
outranks a discovery route. The LAN address is preferred whenever it is known; the
entry's `network` field says which route is selected. Every change is published with
`lan_peer_discovered`, which therefore acts as an upsert. At most 64 devices known
only from inbound sessions are kept; beyond that the one heard from least recently is
dropped and reported lost.

## Transport

### Handshake

Immediately after connecting, the initiator writes its 16 raw UUID bytes and the
listener answers with its own 16 bytes. Each side allows 5 seconds for the exchange.
A sender that opens a connection for a transfer has 3 seconds for connect plus
handshake and aborts if the returned UUID is not the one it expected. The handshake
identifies the peer; it does not authenticate it.

### Control frames

After the handshake both directions carry control frames: a `u32` big-endian length
followed by that many bytes of UTF-8 JSON. The JSON object has a `type` field naming
the frame. A zero length, a length above 1 MiB (1,048,576 bytes), truncated data,
invalid JSON, an unknown `type` or a field beyond its limit ends the session with an
error. Unknown fields are ignored. Reading one control frame — length and payload
together — has a single 30-second budget; writing one also times out after 30 seconds.

The raw content of a file follows its `file` frame directly on the same stream,
without framing, for exactly `size` bytes. File data is written in chunks of up to
256 KiB. A sender gives up when one chunk cannot be written for 120 seconds; a
receiver applies the [stall rule](#stall-rule).

### Frames

| `type` | Fields | Direction and purpose |
| --- | --- | --- |
| `discover` | none | Initiator asks what is listening |
| `identity` | `app`, `alias`, `device_type`, `caps` (default `[]`) | Answer to `discover`; `app` is `"LanDrop"` |
| `text` | `text`, optional `id`, `reply_to`, `reply_preview`, `sent_at` | A text message |
| `batch` | `count`, optional `id`, `reply_to`, `reply_preview`, `voice` | Announces `count` files; `voice` (`{ duration_ms, waveform }`) marks a voice note |
| `dir` | `name` | Sent before a file that lies in a subfolder |
| `file` | `name`, `size` | Header for the raw bytes that follow |
| `done` | none | Ends the unit |
| `ack` | `id`, `ok`, optional `error` | Listener's result for a unit that carried an `id` |
| `chat` | `kind`, `id`, optional `text`, `emoji` | Edit, delete or react; `kind` is `edit`, `delete` or `react` |

Optional fields are omitted when unset. A `text` or `batch` frame without the version 2
fields is byte-for-byte the frame 1.8.x sends, and a `batch` without `voice` is
byte-for-byte the frame 2.0.x sends; tests pin both.

Limits enforced on both send and receive:

| Field | Limit |
| --- | --- |
| Whole control frame | 1 MiB of JSON |
| `text.text`, `chat.text` | 1 MiB; in practice slightly less, because the frame limit includes the JSON envelope |
| `id`, `reply_to` | 1 to 128 bytes |
| `reply_preview` | 800 bytes; the sender keeps at most 200 characters |
| `file.name`, `dir.name` | 4,096 bytes |
| `batch.count` | 100,000 |
| `ack.error` | 1,024 bytes |
| `chat.kind` / `chat.emoji` | 32 / 64 bytes |
| `identity` | `app` and `device_type` 32 bytes, `alias` 256 bytes, 64 capabilities of 64 bytes |
| `batch.voice` | `duration_ms` at most 3,600,000 (one hour); `waveform` at most 128 standard base64 characters |

A sender refuses a text or chat event whose encoded frame would not fit before it
connects, with the error code `text_too_long`.

`batch.voice` is the one field that is clamped on receipt rather than enforced: a
duration beyond the hour is cut to it, a waveform that is too long or not base64 is
dropped, and a `voice` without a usable non-negative `duration_ms` (or not an object)
is ignored. The batch itself is never refused for it. A sender never sends values
outside the bounds.

`sent_at` is the sender's clock in Unix milliseconds. It is only set when the unit has
an `id`.

### Capabilities

| Capability | Meaning |
| --- | --- |
| `ack` | The device sends `ack` frames |
| `chat2` | The device understands `chat` frames |
| `voice1` | The device stores a `batch` with `voice` metadata as a voice note |

Capabilities are advertised in the mDNS `caps` property and in `identity`. Received
lists are de-duplicated, entries longer than 32 bytes are dropped, and at most 16 are
kept. A 1.8.x device advertises none. For a device first seen through a bare UUID
handshake the list is unknown until an identity probe answers; the result is cached
on the device entry.

`chat2` gates sending: a `chat` frame is never sent to a device without it. `ack`
changes how a sender reads silence (see
[Acknowledgement and delivery state](#acknowledgement-and-delivery-state)). `voice1` is
informational: `voice` is sent regardless, and a 2.0.x or 1.8.x device ignores the
field and receives an ordinary audio file. `id` and the other optional fields are sent
regardless of `ack`, relying on old receivers ignoring unknown fields.

## Sessions

A session is everything on one connection after the handshake. These rules are what a
listener enforces against any initiator, well-behaved or not.

### Address check

Before the handshake the listener checks the source address. It must be on the
current LAN as defined above, or be an accepted Tailscale peer (see
[`tailscale-discovery.md`](tailscale-discovery.md)). Anything else is rejected.

### Admission

Inbound connections are counted in two pools, each capped in total and per source
address:

| Pool | Holds | Total | Per address |
| --- | --- | --- | --- |
| Pending | Every connection until its first frame: probes, and transfers about to start | 64 | 8 |
| Transfer | Sessions whose first frame started a unit | 32 | 8 |

A connection that finds the pending pool full is closed at once. When the first frame
starts a unit the session moves to the transfer pool and gives its pending slot back;
if the transfer pool (or this address's share of it) is full, a unit with an `id` is
answered `ack {ok:false, error:"receiver is busy"}` and the session ends. For a text or
chat unit the receiver first reads the sender's closing `done` (waiting at most 2 seconds)
so the refusal is not lost to a connection reset; a file batch sender sees the
connection close.
Probes therefore never compete with transfers for slots, and one address can hold at
most a quarter of the transfer slots. The counts survive a **Rescan**, which restarts
discovery but not the admission state.

### One unit per session

A session carries exactly one unit: `text`, `done` | `chat`, `done` | `batch`, its
files, `done`. After the unit only `done` may follow (or, for a legacy text sender, a
clean close); any other frame ends the session with an error, so one connection
cannot loop units for ever. A first frame that cannot start a unit (`ack`, `identity`,
a `dir` outside a batch) is a protocol error; a bare `done` ends the session quietly.

### Stall rule

A file body must keep moving: in every 60-second window at least 64 KiB must arrive,
or the file must complete. A body that falls below that (about 1 KiB/s) is dropped,
its part file deleted and the session ended. This is far below any working LAN, Wi-Fi
or relayed Tailscale link; it only removes stalled or deliberately dripping streams.
A complete silence survives for one to two windows, depending on where it falls, so a
Wi-Fi drop that TCP rides out or a sender whose disk read blocks for a while does not
fail a large transfer.
Control frames are bounded by their own 30-second budget (see
[Control frames](#control-frames)).

### Probes

- **UUID probe.** Handshake, then close. The listener treats a clean close before any
  frame as a probe and does not add the initiator to its device list: a handshake does
  not prove the initiator has a reachable listener.
- **Identity probe.** Handshake, `discover`, then the listener answers `identity` and
  the session ends. The initiator accepts the answer only if `app` is `"LanDrop"`, and
  has 3 seconds for the whole exchange.

### Text

```text
initiator                         listener
  text {text, id?, ...}  ───────▶
  done                   ───────▶
                         ◀───────  ack {id, ok:true}      (only if id was present)
```

### Files

```text
initiator                         listener
  batch {count, id?, ...} ──────▶
  dir {name}              ──────▶   (only for files inside a subfolder)
  file {name, size}       ──────▶
  <size raw bytes>        ──────▶
  ... repeated count times ...
  done                    ──────▶
                          ◀──────  ack {id, ok}            (only if id was present)
```

The sender expands folders recursively, skips symbolic links and sends every regular
file. Names are relative paths with `/` separators, starting with the folder's own
name. A path that does not exist fails the whole send before connecting. The declared
size comes from the open file handle; if the file ends early the send fails.

The listener must receive exactly `count` files and then `done`. A `done` before that,
or any other frame, fails the batch.

### Chat events

```text
initiator                         listener
  chat {kind, id, ...}   ───────▶
  done                   ───────▶
                         ◀───────  ack {id, ok}
```

`edit` requires `text`. `react` carries the emoji, or no `emoji` to remove the
reaction. A listener that does not recognise `kind`, or receives an `edit` without
text, answers `ack` with `ok:false` and does nothing else; `kind` is a plain string on
the wire precisely so that a future kind is refused instead of breaking the session.

### The sender of a unit

When the first frame is `text`, `chat`, `batch` or `file` and the session has its
transfer slot, the listener records the connection's source address as the
unverified fallback route of the claimed UUID (see
[One device, up to three routes](#one-device-up-to-three-routes)) and publishes the
device with `lan_peer_discovered`, so a device that can reach us can be answered.

### Legacy shapes still accepted

- A single `file` frame outside a batch, followed by `done`.
- A `text` frame followed by a clean close with no `done`, as LanDrop 1.6.12 and
  older sent it.

The current sender produces neither.

## Receiving files

- **Destination.** The per-device folder if one is set, otherwise the default receive
  folder, otherwise the user's Downloads folder on desktop or `files/received` inside
  the app's private data directory on Android. When "sort by date" is on, a
  `DD.MM.YYYY` subfolder is added.
- **Names.** The received name is reduced to a safe relative path: drive prefixes,
  leading `/` or `~`, and `.` and `..` components are dropped; characters no supported
  filesystem stores (`< > : " / \ | ? *` and control characters) and the direction
  marks that could disguise an extension (U+061C, U+200E–U+200F, U+202A–U+202E,
  U+2066–U+2069) become `_`; trailing
  dots and spaces are trimmed; Windows reserved names such as `CON` or `COM1` get a
  leading underscore. The resolved directory must stay inside the receive folder, and
  an existing symlink or junction that leads out of it is refused.
- **Space.** The file is refused if free space is below its size plus a 10 MB reserve
  (checked on every platform, Android included).
- **Writing.** Data goes to a `.landrop-<uuid>.part` file in the receive folder (or
  its date subfolder), never in a nested folder of the transfer, and is renamed into
  place when complete. If the name exists the file is saved as `name (1).ext`,
  `name (2).ext`, and so on; nothing is overwritten. The part file is deleted on every
  path that does not finish it: an error, a cancelled or stalled session, or Quit
  from the tray (which waits up to 2 seconds for receives to clean up). Part files a
  crash left behind are swept at the next start; see [storage](storage.md).
- **Partial batches.** Files completed before a batch failed stay on disk and are
  still reported, flagged as partial.
- **Voice notes.** A batch is received as a voice note only if it carries `voice`,
  announces exactly one file, and that file is not inside a folder, has an audio
  extension (`m4a`, `weba`, `ogg`, `opus`, `mp3`, `wav`, `aac`, `flac`) and is at
  most 32 MiB. It is then written to the app's own `voice/` folder under the app
  data directory (under `files/` on Android) with a new name
  (`voice-note-<date>-<time>-<random>.<ext>`), never to the receive folder, and
  `lan_files_received` carries the clamped `voice` metadata. Anything else is
  received as ordinary files and the event has no `voice`.

## Acknowledgement and delivery state

A unit has an `id` when the interface supplied a message ID, which it does for every
message it sends.

### Listener

- The listener sends `ack` only for units that carried an `id`, so a 1.8.x sender
  never receives a frame it does not know.
- An `ack {ok:true}` means the unit was committed and its event reached the
  interface: a text or chat event once it was handed to the interface, a batch once
  every file was renamed into place, `done` was read and the event was handed over.
  If the event cannot be handed over, the answer is
  `ack {ok:false, error:"receiver could not process the message"}`.
- A failed batch is answered `ack {ok:false}` with a category only — `not enough disk
  space`, `could not write file` or `transfer was interrupted` — never local paths,
  free-space figures or operating-system text, which stay in the local log. That
  answer only reaches a sender that has already written `done` and is waiting.

### Sender

After writing `done`, a sender whose unit had an `id` waits for the matching `ack`:
5 seconds, or 30 seconds for a file batch to a device that advertises `ack` (it
acknowledges only after the last file is on disk, which can take a while on slow
storage).

| What arrives | Device advertises `ack` | Device does not, or is not known to |
| --- | --- | --- |
| `ack` with the same `id` and `ok:true` | `delivered` | `delivered` |
| `ack` with the same `id` and `ok:false` | fails with code `rejected` and the listener's text | same |
| close, timeout, or anything else | fails with code `delivery_unconfirmed` ("Delivery was not confirmed") | `sent`: written in full, receipt unconfirmed |

A device that advertises `ack` always answers, so silence from it is not success: the
unit may or may not have arrived. Retrying is safe, because a receiver merges a retry
by its `id`. A unit without an `id` is `sent` as soon as `done` is written. A 1.8.x
listener closes after `done`, so sends to it finish as `sent` without waiting.

The interface shows a clock while sending, one check for `sent` and two for
`delivered`. A failed message stays in the conversation with **Retry**; one that
failed with `delivery_unconfirmed` reads "May or may not have arrived" instead of
"Not delivered".

## Messages, replies and chat events in the interface

The backend moves frames; the interface owns history and applies these rules.

- **Caption and files.** A message with both text and attachments is sent as a `text`
  unit and then a `batch` unit on two connections, sharing one `id`. The receiving
  interface merges them into one message by sender and `id`, in either order. The
  message counts as delivered only if both units were.
- **Retry.** Retrying reuses the same `id`. The receiver replaces the text and
  replaces attachments of the same name instead of adding a second message. The
  retried files are still saved again under de-duplicated names.
- **Replies.** `reply_to` is the `id` of the quoted message and `reply_preview` a
  short plain-text copy of its text, so the quote renders even when the receiver no
  longer has the original. A preview without `reply_to` is dropped.
- **Edit and delete** are applied only to a message that the same peer sent. A
  deleted message leaves a placeholder.
- **Reactions** may target any message in that peer's conversation. Each side has at
  most one reaction per message.
- **Voice notes** are a `batch` of one audio file with `voice` metadata; the interface
  shows them with a player and a waveform, and previews and notifications read
  "Voice message (0:23)".
- **Older peers.** For a device without `chat2` nothing is sent; an edit or deletion
  is applied locally and the user is told it happened on this device only. Reactions
  are skipped quietly.

## Sending

### Sender queue

File batches queue per device: at most four run to one device at once, and the rest
wait their turn in the order they were sent. A waiting batch opens no connection and
reports no progress until its turn. Four is half of a receiver's per-address transfer
limit, so texts and chat events, which do not queue, still find a slot beside them.
Sending any number of files therefore never meets the receiver's "receiver is busy"
refusal from this side.

### Route selection

Route selection happens before any payload and is bounded at 20 seconds. Known
addresses are tried best first: an address hint from the interface (only if it is on
the current LAN; a hint can never introduce a Tailscale route), the LAN route, the
Tailscale route, and last the unverified inbound fallback. An address that fails is
forgotten. If every known address fails, the local `/24` is swept for the UUID (on
private or link-local networks only) and the send proceeds on the recovered address.
A device that a sweep did not find is not swept for again for 30 seconds. If nothing
answers, the send fails with code `peer_unreachable` ("… is offline or unreachable on
LAN and Tailscale").

### Cancellation and failure

- A text or file send that carries a message ID can be cancelled with
  `lan_cancel_transfer`, whether it is running or still waiting in the queue. It
  rejects with code `cancelled` and its connection, if any, is dropped. The receiver
  sees an incomplete transfer, deletes the part file and reports any files it had
  already completed as a partial batch.
- A chat event cannot be cancelled; it is bounded at 30 seconds from command to
  acknowledgement and fails with code `timeout` after that.
- Once payload has been written there is no automatic retry or route change, because
  repeating a partly delivered unit could duplicate it. An interrupted transfer is
  reported as failed and can be retried by the user.
- There is no resume. A retried batch starts from the first byte.
- On Windows, a connection over Tailscale is checked against the current Tailscale
  route before and after every frame and data chunk, and fails with "Tailscale route
  changed" if the route was withdrawn or replaced.

## Command and event contract

The interface calls these Tauri commands and listens to these events. Command
arguments are camelCase in JavaScript; event payload fields are snake_case.

### Errors

A command that fails rejects with `{ code, message }`: `code` is a stable name the
interface tells failures apart by, and `message` is the text it shows. A code is never
renamed or reused. An error that names the step it happened in ("Batch send:
cancelled") keeps the code of its cause. The frontend wraps every call in one helper
that turns the rejection into a `BridgeError`; anything that is not a backend error (a
plugin's plain-string refusal, an IPC failure) gets the code `unknown`.

| Code | Meaning |
| --- | --- |
| `cancelled` | The user stopped the operation, or the app is quitting |
| `peer_unreachable` | No route to the device answered in time |
| `delivery_unconfirmed` | A device that advertises `ack` neither acknowledged nor refused the unit |
| `text_too_long` | The text cannot fit one control frame; refused before connecting |
| `rejected` | The receiver refused the unit; the message is its reason |
| `invalid_input` | The caller passed something that can never work (a malformed ID, a missing path, a link that may not be opened) |
| `unsupported` | The operation does not exist for this platform, install or media type |
| `timeout` | A deadline passed, or a transfer stopped making progress |
| `protocol` | The peer broke the wire protocol, or ended the session inside a unit |
| `connection` | A connection could not be opened, or its route is no longer valid |
| `disk_full` | The receive folder's volume is too full for the announced file |
| `storage` | Local storage failed: a received file could not be written, or the message history could not be opened, read or saved |
| `io` | An operating-system I/O error, with its own text |
| `task` | A background task was cancelled or panicked |
| `tauri` | The Tauri runtime refused (a path could not be resolved) |
| `platform` | The operating system or its shell refused an integration request |
| `internal` | Something that should not fail did |

### LAN service commands

| Command | Arguments | Result |
| --- | --- | --- |
| `start_lan_service` | none | Binds the listener and starts discovery; rejects with the bind error when TCP 29171 cannot be opened. A no-op when already running |
| `refresh_lan_discovery` | none | Stops discovery, reports every device as lost and starts again (the **Rescan** button) |
| `get_status` | none | `{ ok, app_version, local_ip }`; `ok` is true only while the listener is bound |
| `lan_send_text` | `peerId`, `text`, `peerIp?`, `messageId?`, `replyTo?`, `replyPreview?` | `SendOutcome` |
| `lan_send_files` | `peerId`, `paths`, `peerIp?`, `messageId?`, `replyTo?`, `replyPreview?`, `voice?` | `SendOutcome`; `voice` (`{ duration_ms, waveform }`) is refused with `invalid_input` unless `paths` is one audio file and the values are within bounds |
| `lan_send_chat_event` | `peerId`, `event`, `peerIp?` | `SendOutcome` |
| `lan_cancel_transfer` | `messageId` | `true` if a running or queued send with that ID was cancelled |
| `get_device_identity` | none | `{ id, alias, device_type }` |
| `set_device_alias` | `alias` | The alias actually applied after sanitising |
| `get_receive_folder_settings` | none | `{ default_out_folder, peer_folders, sort_by_date }` |
| `set_default_out_folder` | `folder` | none |
| `set_peer_out_folder` | `peerId`, `folder` (empty clears it) | none |
| `set_receive_sort_by_date` | `enabled` | none |

```ts
type SendOutcome = { status: "delivered" | "sent" | "unsupported" };

type ChatEvent =
  | { kind: "edit"; id: string; text: string }
  | { kind: "delete"; id: string }
  | { kind: "react"; id: string; emoji: string | null };
```

`unsupported` is returned only by `lan_send_chat_event`, when the device lacks `chat2`;
nothing was sent.

### Message history commands

The history is one SQLite database owned by the backend; see [storage](storage.md).
Message bodies are the interface's own JSON and are stored as given.

| Command | Arguments | Result |
| --- | --- | --- |
| `history_load` | none | `{ messages, imported, quarantined }`: every message, oldest first; whether the one-time import has run; and where a damaged database was moved this session, or `null` |
| `history_apply` | `upserts`, `deletes` (message IDs) | One transaction: the deletes, then the upserts, each replacing a stored message with the same `id`. One malformed message rejects the whole change |
| `history_import_legacy` | `messages` | `{ inserted, alreadyImported }`. Runs once per database and never replaces a stored message |
| `history_stats` | none | `{ count, bytes }`: messages stored and the database file's size |
| `history_load_conversation` | `peerId`, `before?` (a message ID), `limit` | Up to `limit` messages of one conversation, oldest first: the latest, or those just older than `before`. Not used by the interface yet |
| `backup_app_state_file` | none | Copies `app-state.json` to `app-state.v2.backup.json` unless that backup exists; resolves with whether a copy was written |
| `quarantine_app_state_file` | none | Moves an unreadable `app-state.json` aside and resolves with its new path, or `null` when there is no file; rejects with `invalid_input` when the file can be read |

A database that cannot be opened rejects every history command with `storage` for the
rest of the session.

### File and media commands

Raw-body commands take the bytes as the request body (on Android the IPC carries them
as a JSON byte array) and are limited to 512 MiB unless stated otherwise.

| Command | What it does |
| --- | --- |
| `allow_media_paths` | `paths` → the input paths added to the asset-protocol scope: existing regular files with an image, video or audio extension, never directories or links |
| `get_thumbnail` | `path`, `maxPx?` → path of a cached thumbnail, 64 to 1,024 px (default 320), or `null` for non-images, undecodable files and images over the decode budget (50 MP) |
| `get_file_info` | `path` → `{ name, size_bytes, type, count }`; `count` is the number of files in a folder |
| `read_file_preview` | `path`, `maxLines?` → at most 256 KiB of text |
| `save_clipboard_image` | Raw body, MIME type in the `x-mime` header (image, video or audio). Writes a new, unpredictably named file to the cache's `paste/` folder and returns its path; an unknown type is refused |
| `save_voice_note` | Raw body of at most 32 MiB, the recorder's MIME type in `x-mime`: `audio/mp4` → `.m4a`, `audio/webm` → `.weba`, `audio/ogg` → `.ogg`; anything else is refused. Writes a new file to the app data `voice/` folder and returns its path |
| `save_temp_for_send` | Android staging. Raw body, URL-encoded name in `x-file-name`; writes `send_cache/<random id>/<name>` in the app cache and returns the path |
| `save_history_file` | Android staging. Raw body and `x-file-name`; writes a durable copy to `media_history/<random id>_<name>` and returns the path |
| `cleanup_send_cache` | `paths?`. With `paths`, removes only the staging directories that hold those files; without, every staging directory no send still needs (staged for a send that has not started, or in flight) |
| `delete_history_files` | `paths` → deletes only regular files inside the app's own `media_history/` and `voice/` folders; anything else is ignored |
| `read_content_uri` | `uri` → the bytes behind a `content://` URI from the Android picker, as a raw response. Anything else is refused with `invalid_input`, and off Android with `unsupported` |
| `get_clipboard_files` | The files on the clipboard |
| `get_explorer_selection` | The files selected in the foreground Explorer window (Windows), or copied in the file manager elsewhere |

### Other commands

| Area | Commands |
| --- | --- |
| Shell | `open_file`, `open_url`, `open_chat_link` (http and https only), `show_in_explorer` |
| Platform | `get_platform_info`, `set_mica` |
| Windows Firewall | `firewall_status`, `allow_through_firewall` (rejects with `cancelled` when the user declines the prompt) |
| Notifications | `show_native_notification`, `take_notification_activations` |

### Events

| Event | Payload |
| --- | --- |
| `lan_peer_discovered` | `{ id, alias, device_type, ip, port, network, lan_ip, tailscale_ip, caps }`; `network` is `"lan"` or `"tailscale"`; `lan_ip` is `null` for a device known only from an inbound session. Emitted for new devices and for every change to an existing one |
| `lan_peer_lost` | `{ id }` |
| `lan_text_received` | `{ peer_id, text, id?, reply_to?, reply_preview?, sent_at? }` |
| `lan_files_received` | `{ peer_id, files, file_details: [{ name, path, size }], file_count, partial?, expected_files?, id?, reply_to?, reply_preview?, voice? }` |
| `lan_chat_event` | `{ peer_id, kind, id, text?, emoji? }` |
| `lan_transfer_progress` | see below |
| `tailscale_status` | `{ state: "available" \| "unavailable" \| "stopped", message }` |
| `lan_log` | `{ level, text }`, shown in the in-app log |
| `native-notification-activated` | a notification the user clicked |

Optional fields are absent, not `null`, when unset. In `lan_files_received`, `files`
and `file_details` list at most 200 entries; `file_count` is the number of files
written. The batch fields (`partial`, `expected_files`, `id`, `reply_to`,
`reply_preview`) are absent for a file that arrived outside a batch, and `voice` is
present only when the file was stored as a voice note.

`lan_transfer_progress` has `direction` (`send` or `receive`) and `phase` (`start`,
`transferring`, `done` or `error`), plus `peer_id` and, when the unit has an `id`,
`message_id`.

- **Send:** `total_bytes`, `total_files`, `sent_bytes`, `sent_files`, `current_file`;
  `status` on `done`. A send that fails or is cancelled ends with phase `error`
  carrying `error` and no counters. Intermediate events are limited to one per 100 ms or per 1% of the
  total, whichever comes first.
- **Receive:** `total_files`, `received_files`, `total_bytes`, `received_bytes`,
  `current_file`; `error` on `error`. Each file announces its size only when it
  starts, so `total_bytes` is the sum announced so far and grows during a batch.

Every transfer emits `start` first and exactly one of `done` or `error` last; the
interface counts active transfers from these to avoid restarting for an update
mid-transfer.

## Compatibility with older versions

- Every frame 1.8.x and 2.0.x send still parses, and the optional fields default to
  unset.
- Older versions ignore fields they do not know: 1.8.x accepts `text` and `batch`
  frames that carry `id`, `reply_to`, `reply_preview` or `sent_at`, and 1.8.x and
  2.0.x accept a `batch` with `voice` and save the voice note as an ordinary audio file
  in their receive folder.
- 1.8.x does not know the `ack` and `chat` frame types. It never receives an `ack`
  because it never sends an `id`, and never receives `chat` because it does not
  advertise `chat2`.
- With a 1.8.x peer, messages end as `sent` rather than `delivered`; edits, deletions
  and reactions stay local; a caption and its files arrive as two separate messages.
- Older senders do not queue. One that starts more than eight transfers to this device
  at the same moment has the extra ones refused; they fail on the sender, where they
  can be retried.

## Ports and firewall

| Port | Use |
| --- | --- |
| TCP `29171` | Handshake, probes and all transfers |
| UDP `5353` | mDNS |

On Windows **Settings → Tailscale → Allow** creates two
inbound rules for the LanDrop executable on every network profile: TCP `29171` from
the local subnet and `100.64.0.0/10`, and UDP `5353` from the local subnet. LanDrop
installs per user, so the installer cannot add firewall rules and does not try; the
in-app helper asks for administrator approval once. A development
build runs from a different path and is not covered by them.

If the listener cannot bind the port at start it retries five times, 800 ms apart,
then `start_lan_service` rejects with the error; the interface names the port and
what to do, and **Refresh** tries again. After five consecutive accept errors a
running listener rebinds.

## What the protocol does not provide

- **Encryption.** Text and files cross the LAN in the clear. Tailscale encrypts its
  own tunnel, not the LAN route.
- **Authentication or pairing.** Any host that can connect and present a UUID is
  accepted as that device. The same-`/24` and Tailscale source checks reduce
  accidental exposure; they do not establish trust, and the admission limits bound
  what one address can hold, not who it claims to be.
- **Receiver approval.** Incoming text is shown and incoming files are written
  without asking.
- **Integrity.** There is no checksum or digest beyond TCP's. A received file is
  trusted to be complete when its byte count matches the declared size.
- **Resume or replay.** An interrupted transfer starts again from the beginning, by
  hand.
- **Offline delivery.** Both devices must be running and reachable at the same time.
  The sender queue only orders sends to a device that is reachable now.
- **IPv6.** Discovery, the listener and the Tailscale integration are IPv4 only.

Open work on these points is tracked in [`../backlog.md`](../backlog.md).
