# LanDrop protocol

This is the maintained reference for how LanDrop devices find each other and exchange
messages and files: LAN discovery, the TCP wire protocol (version 2), and the command
and event contract between the native backend and the interface. It describes the
behaviour of the current source. The original 2.0 design is kept as a record in
[`../design/2026-10-24-chat-redesign.md`](../design/2026-10-24-chat-redesign.md);
Tailscale discovery has its own document,
[`tailscale-discovery.md`](tailscale-discovery.md).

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
- Version 2 adds message IDs, acknowledgements, replies and edit/delete/react events
  as optional fields and capability-gated frames, so 2.x and 1.8.x devices still
  exchange text and files.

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

The record carries the local address chosen when the service started. Changing the
alias re-registers the record. If no usable local address exists, or the mDNS daemon
cannot start, the device does not advertise but still listens, and the healer scan
below runs whenever a local address is available.

When a record resolves, LanDrop ignores it unless the port is `29171`, the `id` is a
valid UUID other than its own, and one of the advertised IPv4 addresses is on the
current LAN. mDNS is treated as a hint: the device becomes visible only after a UUID
probe to that address returns the advertised UUID. mDNS removals are not acted on
directly; the route monitor below decides when a device is gone.

### Healer scan

Every 30 seconds LanDrop probes every other host address of the local `/24` on TCP
`29171`, 16 at a time, with a 700 ms budget per probe. A probe is only the UUID
handshake. A new UUID, or a known UUID at a new address, is added to the device list.
Because a UUID handshake carries no name, the scan then asks a device whose
capabilities are still unknown for its identity (see [Probes](#probes)) to learn its
alias, type and capabilities; until then it is shown as `Device-<first 8 characters>`.

### Route monitor

Every 15 seconds each known address of each visible device is re-probed: a UUID probe
for LAN addresses, an identity probe for Tailscale addresses. An address that fails is
forgotten unless it was confirmed again after the check began. A device is removed
from the live list (`lan_peer_lost`) when it has no address left.

### One device, up to two routes

Devices are keyed by UUID. Each entry holds at most one LAN address and one Tailscale
address. The LAN address is preferred whenever it is known; the entry's `network`
field says which route is selected. Every change is published with
`lan_peer_discovered`, which therefore acts as an upsert.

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
error. Unknown fields are ignored. Reading or writing a control frame times out after
30 seconds.

The raw content of a file follows its `file` frame directly on the same stream,
without framing, for exactly `size` bytes. File data is written in chunks of up to
256 KiB; a side that waits 120 seconds for file data without progress gives up.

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

Only `chat2` gates behaviour: a `chat` frame is never sent to a device without it.
`voice1` is informational: `voice` is sent regardless, and a 2.0.x or 1.8.x device
ignores the field and receives an ordinary audio file.
`id` and the other optional fields are sent regardless of `ack`, relying on old
receivers ignoring unknown fields.

## Sessions

A session is everything on one connection after the handshake. The listener accepts
at most 32 sessions at once and closes further connections immediately.

Before the handshake the listener checks the source address. It must be on the
current LAN as defined above, or be an accepted Tailscale peer (see
[`tailscale-discovery.md`](tailscale-discovery.md)). Anything else is rejected.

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
or any other frame, fails the batch. A session ends after one batch.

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

### After the first frame

When the first frame is `text`, `chat`, `batch` or `file`, the listener adds or
updates the initiator in its device list with the connection's source address, so a
device that can reach us can be answered on the same route.

### Legacy shapes still accepted

- A single `file` frame outside a batch, followed by `done`.
- A `text` frame followed by a clean close with no `done`, as LanDrop 1.6.12 and
  older sent it.

The current sender produces neither.

## Receiving files

- **Destination.** The per-device folder if one is set, otherwise the default receive
  folder, otherwise the user's Downloads folder on desktop or a `files/received`
  folder inside the app's private data directory on Android. When "sort by date" is
  on, a `DD.MM.YYYY` subfolder is added.
- **Names.** The received name is reduced to a safe relative path: drive prefixes,
  leading `/` or `~`, and `.` and `..` components are dropped; characters no supported
  filesystem stores (`< > : " / \ | ? *` and control characters) become `_`; trailing
  dots and spaces are trimmed; Windows reserved names such as `CON` or `COM1` get a
  leading underscore. The resolved directory must stay inside the receive folder, and
  an existing symlink or junction that leads out of it is refused.
- **Space.** On Windows, macOS and Linux the file is refused if free space is below
  its size plus a 10 MB reserve. Android does not check.
- **Writing.** Data goes to a `.landrop-<uuid>.part` file beside the destination and
  is renamed when complete. If the name exists the file is saved as `name (1).ext`,
  `name (2).ext`, and so on; nothing is overwritten. A failed receive deletes its part
  file.
- **Partial batches.** Files completed before a batch failed stay on disk and are
  still reported, flagged as partial.
- **Voice notes.** A batch is received as a voice note only if it carries `voice`,
  announces exactly one file, and that file is not inside a folder, has an audio
  extension (`m4a`, `weba`, `ogg`, `opus`, `mp3`, `wav`, `aac`, `flac`) and is at
  most 32 MiB. It is then written to the app's own `voice/` folder under the app
  data directory (under `files/` on Android) with a new name
  (`voice-note-<date>-<time>-<random>.<ext>`), never to the receive folder, and
  `lan_files_received` carries the clamped `voice` metadata. Anything else is
  received as ordinary files and the event has no `voice`. Part files of a voice
  note live in `voice/` too, which the startup sweep covers.

## Acknowledgement and delivery state

A unit has an `id` when the interface supplied a message ID, which it does for every
message it sends.

- The listener sends `ack` only for units that carried an `id`, so a 1.8.x sender
  never receives a frame it does not know.
- **Text:** `ack {ok:true}` is sent as soon as the backend has passed the message to
  the interface. It confirms receipt by the application, not that the message was
  written to history.
- **Batch:** `ack {ok:true}` is sent after every file has been renamed into place and
  `done` was read. If the batch fails, `ack {ok:false, error}` is attempted, but it
  only reaches a sender that has already written `done` and is waiting.
- **Chat event:** `ack {ok:true}` after the event was passed to the interface,
  `ok:false` for an unsupported kind.

After writing `done`, a sender whose unit had an `id` waits up to 5 seconds:

| What arrives | Result |
| --- | --- |
| `ack` with the same `id` and `ok:true` | `delivered` |
| `ack` with the same `id` and `ok:false` | the send fails with the listener's error text |
| close, timeout, or anything else | `sent`: written in full, receipt unconfirmed |

A unit without an `id` is `sent` as soon as `done` is written. A 1.8.x listener closes
after `done`, so sends to it finish as `sent` without waiting.

The interface shows a clock while sending, one check for `sent`, two for `delivered`,
and keeps failed messages in the conversation with **Retry**.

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
  short copy of its text, so the quote renders even when the receiver no longer has
  the original. A preview without `reply_to` is dropped.
- **Edit and delete** are applied only to a message that the same peer sent. A
  deleted message leaves a placeholder.
- **Reactions** may target any message in that peer's conversation. Each side has at
  most one reaction per message.
- **Older peers.** For a device without `chat2` nothing is sent; an edit or deletion
  is applied locally and the user is told it happened on this device only. Reactions
  are skipped quietly.

## Cancellation and failure

- A send that carries a message ID can be cancelled with `lan_cancel_transfer`. The
  pending send rejects with the exact string `cancelled` and its connection is
  dropped. The receiver sees an incomplete transfer, deletes the part file and reports
  any files it had already completed as a partial batch.
- Route selection happens before any payload: known addresses are tried LAN first,
  then Tailscale. An address hint from the interface is used only if it is on the
  current LAN; a hint can never introduce a Tailscale route. An address that fails is
  forgotten. If every known address fails, the local `/24` is scanned for the UUID and
  the send proceeds on the recovered address. If that fails too, the send rejects
  with "offline or unreachable on LAN and Tailscale".
- Once payload has been written there is no automatic retry or route change, because
  repeating a partly delivered unit could duplicate it. An interrupted transfer is
  reported as failed and can be retried by the user.
- There is no resume. A retried batch starts from the first byte.
- On Windows, a connection over Tailscale is checked against the current Tailscale
  route before and after every frame and data chunk, and fails with "Tailscale route
  changed" if the route was withdrawn or replaced.

## Command and event contract

The interface calls these Tauri commands and listens to these events. Command
arguments are camelCase in JavaScript; event payload fields are snake_case. A command
that fails rejects with a plain string.

### LAN service commands

| Command | Arguments | Result |
| --- | --- | --- |
| `start_lan_service` | none | Starts discovery and the listener; a no-op when already running |
| `stop_lan_service` | none | Stops them and reports every device as lost |
| `refresh_lan_discovery` | none | Stops and starts the service (the **Rescan** button) |
| `lan_send_text` | `peerId`, `text`, `peerIp?`, `messageId?`, `replyTo?`, `replyPreview?` | `SendOutcome` |
| `lan_send_files` | `peerId`, `paths`, `peerIp?`, `messageId?`, `replyTo?`, `replyPreview?`, `voice?` | `SendOutcome`; `voice` (`{ duration_ms, waveform }`) is refused unless `paths` is one audio file and the values are within bounds |
| `lan_send_chat_event` | `peerId`, `event`, `peerIp?` | `SendOutcome` |
| `lan_cancel_transfer` | `messageId` | `true` if an in-flight send was cancelled |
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

`unsupported` is returned only by `lan_send_chat_event`, when the peer lacks `chat2`;
nothing was sent.

### Other commands

| Area | Commands |
| --- | --- |
| Media | `allow_media_paths` (adds exact image, video or audio files to the asset-protocol scope; never directories), `get_thumbnail` (path of a cached thumbnail, 64 to 1,024 px, default 320), `read_file_bytes` (raw response body), `read_file_preview` (at most 256 KiB of text), `get_file_info` |
| Clipboard and staging | `save_clipboard_image` (raw request body, MIME type in the `x-mime` header), `get_clipboard_files`, `save_temp_for_send`, `save_history_file`, `delete_history_files` (only files inside the app's `media_history/` and `voice/` folders), `cleanup_send_cache` |
| Voice notes | `save_voice_note` (raw request body of at most 32 MiB, the recorder's MIME type in the `x-mime` header: `audio/mp4` → `.m4a`, `audio/webm` → `.weba`, `audio/ogg` → `.ogg`; anything else is refused). Writes a new file to the app data `voice/` folder and returns its path |
| Shell | `open_file`, `open_url`, `open_chat_link`, `show_in_explorer`, `get_explorer_selection` |
| Platform | `get_status`, `get_platform_info`, `set_mica` |
| Windows Firewall | `firewall_status`, `allow_through_firewall` |
| Notifications | `show_native_notification`, `take_notification_activations` |

### Events

| Event | Payload |
| --- | --- |
| `lan_peer_discovered` | `{ id, alias, device_type, ip, port, network, lan_ip, tailscale_ip, caps }`; `network` is `"lan"` or `"tailscale"`. Emitted for new devices and for every change to an existing one |
| `lan_peer_lost` | `{ id }` |
| `lan_text_received` | `{ peer_id, text, id?, reply_to?, reply_preview?, sent_at? }` |
| `lan_files_received` | `{ peer_id, files, file_details: [{ name, path, size }], id?, reply_to?, reply_preview?, partial, expected_files, voice? }`; the legacy single-file shape carries only the first three; `voice` only when the file was stored as a voice note |
| `lan_chat_event` | `{ peer_id, kind, id, text?, emoji? }` |
| `lan_transfer_progress` | see below |
| `tailscale_status` | `{ state: "available" \| "unavailable" \| "stopped", message }` |
| `lan_log` | `{ level, text }`, shown in the in-app log |
| `native-notification-activated` | a notification the user clicked |

`lan_transfer_progress` has `direction` (`send` or `receive`) and `phase` (`start`,
`transferring`, `done` or `error`), plus `peer_id` and, when the unit has an `id`,
`message_id`.

- **Send:** `total_bytes`, `total_files`, `sent_bytes`, `sent_files`, `current_file`;
  `status` on `done`; `error` on `error`. Intermediate events are limited to one per
  100 ms or per 1% of the total, whichever comes first.
- **Receive:** `total_files`, `received_files`, `total_bytes`, `received_bytes`,
  `current_file`; `error` on `error`. Each file announces its size only when it
  starts, so `total_bytes` is the sum announced so far and grows during a batch.
  Intermediate events are limited to about ten per second per batch.

Every receive that emits a terminal phase has emitted `start` first; the interface
counts active receives from these to avoid restarting for an update mid-transfer.

## Compatibility with 1.8.x

- Every frame 1.8.x sends still parses, and the optional fields default to unset.
- 1.8.x ignores the fields it does not know, so it accepts `text` and `batch` frames
  that carry `id`, `reply_to`, `reply_preview` or `sent_at`.
- 1.8.x does not know the `ack` and `chat` frame types. It never receives an `ack`
  because it never sends an `id`, and never receives `chat` because it does not
  advertise `chat2`.
- With a 1.8.x peer, messages end as `sent` rather than `delivered`; edits, deletions
  and reactions stay local; a caption and its files arrive as two separate messages.

## Ports and firewall

| Port | Use |
| --- | --- |
| TCP `29171` | Handshake, probes and all transfers |
| UDP `5353` | mDNS |

On Windows the installer hook and **Settings → Tailscale → Allow** create the same two
inbound rules for the LanDrop executable on every network profile: TCP `29171` from
the local subnet and `100.64.0.0/10`, and UDP `5353` from the local subnet. LanDrop
installs per user, so the installer runs without elevation; the in-app helper asks for
administrator approval once and is the dependable way to add the rules. A development
build runs from a different path and is not covered by them.

If the listener cannot bind the port at start it retries five times, 800 ms apart,
then gives up for that run. After five consecutive accept errors it rebinds.

## What the protocol does not provide

- **Encryption.** Text and files cross the LAN in the clear. Tailscale encrypts its
  own tunnel, not the LAN route.
- **Authentication or pairing.** Any host that can connect and present a UUID is
  accepted as that device. The same-`/24` and Tailscale source checks reduce
  accidental exposure; they do not establish trust.
- **Receiver approval.** Incoming text is shown and incoming files are written
  without asking.
- **Integrity.** There is no checksum or digest beyond TCP's. A received file is
  trusted to be complete when its byte count matches the declared size.
- **Resume or replay.** An interrupted transfer starts again from the beginning, by
  hand.
- **Offline delivery.** Both devices must be running and reachable at the same time.
- **IPv6.** Discovery, the listener and the Tailscale integration are IPv4 only.

Open work on these points is tracked in [`../backlog.md`](../backlog.md).
