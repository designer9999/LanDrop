# Storage

Where LanDrop keeps things on disk, per platform, what writes and reads each file, and
what is cleaned up automatically. The wire protocol is in [protocol.md](protocol.md);
Android specifics are in [android.md](android.md).

## Directories

LanDrop uses the platform's app directories under the identifier `com.landrop.app` on
desktop. Android keeps everything in the app's private storage.

| | Windows | macOS | Linux | Android |
| --- | --- | --- | --- | --- |
| Data | `%APPDATA%\com.landrop.app` | `~/Library/Application Support/com.landrop.app` | `$XDG_DATA_HOME/com.landrop.app` (default `~/.local/share/…`) | The app's private data directory; media under its `files/` |
| Cache | `%LOCALAPPDATA%\com.landrop.app` | `~/Library/Caches/com.landrop.app` | `$XDG_CACHE_HOME/com.landrop.app` (default `~/.cache/…`) | The app's private cache directory |
| Default receive folder | Downloads | Downloads | The XDG download folder, else `~/Downloads` | `files/received/` in the data directory |

The theme (seed colour, scheme variant, light or dark, Mica) is kept in the WebView's
own `localStorage`, not in a file LanDrop writes. On desktop the window-state plugin
keeps the window's size and position in `.window-state.json` in the app config
directory (the data directory on Windows and macOS, `~/.config/com.landrop.app` on
Linux); it is skipped on Wayland.

## The data directory

| File or folder | Contents | Written by |
| --- | --- | --- |
| `device_id.txt` | This device's UUID | Backend, once |
| `landrop-private-identity-v1/landrop-device-key-v1.pk8` | Ed25519 signing key, protected with DPAPI on Windows | Backend, once |
| `landrop-private-identity-v1/peers-v1.json` | This installation's UUID and public key, plus device ID to public key bindings | Backend, atomically |
| `device_alias.txt` | The device name; the host name until the user changes it | Backend, atomically |
| `receive_folders.json` | Default receive folder, per-device folders, sort by date | Backend, atomically |
| `app-state.json` | The settings snapshot (below) | Frontend, through the store plugin |
| `history.sqlite3` (with `-wal` and `-shm` while open) | The message history (below) | Backend |
| `tailnet_peers.json` | Android only: devices that reached this phone over Tailscale | Backend |
| `media_history/` (Android: `files/media_history/`) | Durable copies of files picked on Android and sent | Backend, on the frontend's request |
| `voice/` (Android: `files/voice/`) | Voice notes, recorded here or received | Backend |
| `files/received/` | Android only: received files when no receive folder is set | Backend |

### Device identity

Only a missing `device_id.txt` creates a new UUID. A file that cannot be read is
retried; if it still cannot be read, the session runs with a temporary UUID that is
not saved, so the stored identity survives. A file that holds something other than a
UUID is overwritten with a new UUID.

Transfers require a persistent UUID and a matching private identity. A temporary
UUID can still open the app but cannot start the listener. On Unix the private
directory is mode 0700 and the secret file is mode 0600. Discovery never inserts
peer keys. The first encrypted transfer handshake saves the peer binding under
a lock before releasing the session. Forgetting a device invalidates its active
sessions and removes its binding. Deleting messages preserves it.

The database, previews, media, voice notes and received files retain their
existing formats. Transfer encryption does not encrypt these stored copies.

### Settings snapshot

`app-state.json` holds one key, `app-state`, with:

| Field | Contents |
| --- | --- |
| `version` | `3` |
| `devices` | Known devices: ID, name, type, capabilities, avatar colour and icon; addresses and folders are not saved here |
| `lastReadAt` | The read marker of each conversation |
| `notificationsEnabled`, `popOnReceive` | Notification settings |
| `hotkeys` | The global shortcut |
| `activeDeviceId`, `receiveOptions` | Always `null` and `{}`; receive routing lives in `receive_folders.json` |

Messages are not in the snapshot. It is saved shortly after a change and at once when
the window loses focus, is hidden (an Android app going to the background) or closes.
It is never saved before it has been read. A snapshot of any other version, such as
one from 2.0.x with its messages, is not used: the defaults apply and the next save
replaces it. So is a file that cannot be parsed; no copy of it is kept. A file that
cannot be read right now (locked, not permitted) is not written for the rest of the
session, so good settings are not replaced, and the user is told.

### Message history

`history.sqlite3` is an SQLite database (rusqlite with bundled SQLite) owned by the
backend: one connection, opened at startup on a blocking thread, used only under its
lock. It runs in WAL mode.

- **Schema.** One row per message in `messages(id, peer_id, ts, seq, body)`, where
  `body` is the interface's message JSON exactly as it was sent and `seq` keeps the
  stored order of messages with equal timestamps; a `meta` table records the next
  `seq`. Migrations are numbered by SQLite's `user_version`; a released step is never
  edited.
- **Limits.** An ID of at most 256 bytes, a timestamp of at most 64 bytes, a body of
  at most 8 MiB. The interface does not send a message beyond them; it keeps showing
  it until the app closes and tells the user it is not saved.
- **Writing.** The interface compares each new message list with the previous one by
  object identity, collects the changes per message ID for 250 ms, and writes them in
  one transaction (`history_apply`), one write at a time. A failed write is kept and
  retried after 1, 2, 4 … up to 30 seconds, with any later changes on top; nothing is
  dropped. The queue is flushed when the window loses focus, is hidden or unloads, and
  before an update installs. There is no message limit.
- **Opening.** Before anything is written the database must pass SQLite's quick check
  and have a schema this version can read. A file that is not a database, fails the
  check or was written by a newer LanDrop is deleted with its sidecar files (`-wal`,
  `-shm`, `-journal`), a new, empty database is created, and the log and the user are
  told once: "Message history was damaged and has been reset." No copy is kept. A
  database that cannot be opened for another reason (locked, not permitted) is left
  exactly as it is: every history command fails with `storage` for the session,
  nothing is deleted or created in its place, and new messages are shown but not
  saved.

## Receive folders and part files

Received files go to the per-device folder, the default receive folder or the
platform default above, optionally in a `DD.MM.YYYY` subfolder. A file is written as
`.landrop-<uuid>.part` in that folder (never in a nested folder of the transfer) and
renamed into place when complete; an existing file is never overwritten. The part file
is deleted on every path that does not finish it.

Part files a crash, kill or power loss left behind are removed at the next start. The
sweep looks in the platform default receive folder, the `voice/` folder, the default
receive folder and every per-device folder, and in their date subfolders. It removes
only regular files whose name is exactly `.landrop-<uuid>.part` and that were last
written before the app started.

## App-owned media copies

| Location | What | Removed |
| --- | --- | --- |
| Data `media_history/` | Durable copies of files sent from Android, so the message can still show them after the picker's URI has expired | When no message shows the file any more |
| Data `update-drafts-v1.json` | One Android in-app update's drafts, outside FileProvider roots. While present at launch, private camera and voice cleanup waits until the next launch. | Removed after restore or cancellation. |
| Data `media_history/camera-<uuid>/` | One confirmed Android camera or gallery item or a draft attachment retained for an update. The draft, transfer and history use the same private copy. | On draft removal or last message removal. After opening history, startup also removes unreferenced directories from previous runs. |
| Cache `camera-takes/` | New photos and videos while the Android camera is open | When the camera closes, or when next opened after interruption |
| Data `voice/` | Voice notes, recorded (`save_voice_note`) or received; at most 32 MiB each | When no message shows the file any more; a recording discarded from a draft at once. At startup, voice notes from earlier runs that no stored message names (a draft left when the app quit) are deleted, unless the history failed to open |
| Cache `send_cache/` | Android staging copies, one directory per picked file | After the send that used them, and all of them at startup |
| Cache `thumbnails/` | Generated thumbnails, turned upright, keyed by the source's path, file size and modification time and the requested size | At startup: older than 30 days, then the oldest until the folder is at most 256 MiB |
| Cache `paste/` | Pasted images, videos and audio, under unpredictable names | At startup: older than 90 days, then the oldest until the folder is at most 1 GiB |
| Cache `notification-icon.png` | Windows: the bundled icon for toasts | Rewritten when it differs |

"No message shows the file" covers deleting a message, clearing a conversation and
forgetting a device. `delete_history_files` deletes only regular files inside
`media_history/` and `voice/`; a path that leads anywhere else is ignored.

A pasted file is the sender's own copy in its conversation. Once the paste cache
prunes it, the sender's bubble shows the file as unavailable; the receiver's copy is
in its receive folder and is not affected.

## What is never deleted automatically

- Received files in any receive folder, including `files/received/` on Android.
  Deleting or clearing a conversation removes the messages, not the files.
- Files exported on Android to `Pictures/LanDrop` or `Download/LanDrop`.
- Messages: the history has no limit and no pruning. Only the user removes messages,
  except that a damaged history is reset (above).
- `device_id.txt`, `receive_folders.json` and `app-state.json`.

Uninstalling LanDrop on Android removes everything in its private storage, but not
exported files.
