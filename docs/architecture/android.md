# Android

How the Android build differs from the desktop builds. The interface and the LAN
protocol are shared with desktop; this document covers only what is Android-specific:
identity, storage, the file helper plugin, the foreground service, notifications and
permissions. The wire protocol is described in [protocol.md](protocol.md).

## Identity and packaging

| Item | Value |
| --- | --- |
| Android application ID | `io.github.designer9999.landrop` |
| Desktop identifier (unchanged) | `com.landrop.app` |
| Minimum / target Android API | 24 / 36 |
| Published ABI | arm64 (`landrop-android-arm64-release.apk`) |
| Device type advertised to peers | `mobile` |

The Android identifier is a platform override on top of the shared Tauri
configuration, so desktop installs, their updater trust and their saved data are not
affected by it. The application ID was replaced in 1.8.2 after the signing-key
incident; an install under the old identity is a different app to Android and is
neither upgraded nor migrated. See [SECURITY.md](../../SECURITY.md) and
[Android signing](../release/android-signing.md).

The manifest also declares the Android TV launcher category and a TV banner. That is
launcher metadata only; remote-control navigation has not been tested.

Android has no in-app updater: the updater plugin is registered on desktop only. In
Settings, **Download latest Android APK** opens the browser at the latest release's
APK, and the user installs it over the existing app.

## Layers

```text
Svelte interface (shared)
  ├─ Rust commands (shared)             LAN service, staging, thumbnails, history files
  ├─ Tauri fs plugin (Android grants)   reads picker content:// URIs
  ├─ Tauri notification plugin          incoming-message notifications, sent from Rust
  └─ file-helper plugin (Kotlin)        display names, open, export
```

The frontend decides between the desktop and mobile paths from the user agent. The
`file-helper` plugin exists only on Android and is registered by the Rust setup code
under the Android application ID.

## File helper plugin

The window's Android capability grants three plugin commands:

| Command | Permission | What it does |
| --- | --- | --- |
| `plugin:file-helper\|getFileName` | `file-helper:allow-get-file-name` | Returns `{ name, mimeType }` for a picker `content://` URI from Android's content resolver. If the provider reports no display name, a name is generated from the MIME type (`IMG_<time>.jpg`, `VID_<time>.mp4`, `file_<time>`). |
| `plugin:file-helper\|openFile` | `file-helper:allow-open-file` | Opens one app-owned attachment in another app through the FileProvider with a read-only URI grant. |
| `plugin:file-helper\|saveToDownloads` | `file-helper:allow-save-to-downloads` | Exports one app-owned attachment to shared storage and resolves with `{ savedPath }` (the destination URI). |

`openFile` and `saveToDownloads` accept a path only if, after canonicalisation, it is
a readable regular file inside one of LanDrop's three attachment directories (received
files, media history, send cache). Anything else is rejected, including `..` paths and
sibling directories with a similar name; a JVM unit test covers this rule. The
FileProvider (`<applicationId>.fileprovider`, not exported) exposes the same three
directories and nothing else.

## Sending a picked file

1. The system picker returns `content://` URIs. Rust cannot read these, so the
   composer asks `getFileName` for the display name and shows the attachment with an
   unknown size.
2. At send time each URI is read through the fs plugin and handed to Rust twice as a
   raw request body, with the URL-encoded name in the `x-file-name` header:
   - `save_temp_for_send` writes the transfer copy into the app cache under
     `send_cache/<random id>/<sanitised name>`, so two picks with the same name cannot
     collide and the name on the wire stays the display name;
   - `save_history_file` writes a durable copy into the app's private files under
     `media_history/<random id>_<sanitised name>`. The message keeps this path,
     because a picker URI stops being readable after the app restarts.
3. `lan_send_files` sends the staged copies exactly as on desktop.
4. `cleanup_send_cache` removes the staged copies when the send finishes, whether it
   succeeded or failed.

The whole file passes through WebView memory during step 2, so staging a large file
needs at least its size in memory; there is no streaming path from a content URI yet.

History copies are deleted through `delete_history_files` when their messages are
removed and no remaining message uses them. That command deletes only regular files
inside the media-history directory.

## Receiving, opening and exporting

With no receive folder configured (the default), received files are written to the
app's private files directory under `received/`. They are not placed in the shared
Downloads folder and are not visible to other apps until the user exports them. The
optional date sorting adds a dated subfolder below that directory.

Images and videos open in the in-app viewer. The current interface does not offer an
"open in another app" action on Android, so nothing in it calls `openFile` for an
attachment; received files leave the app through **Save**.

**Save** (in a received message's menu or in the viewer) calls `saveToDownloads`:

- Android 10 and later (API 29+): the file is inserted through MediaStore, images into
  `Pictures/LanDrop` and everything else into `Download/LanDrop`. The entry is marked
  pending while a single worker thread streams the bytes in 64 KiB blocks, then
  published. No storage permission is needed.
- Android 7 to 9 (API 24 to 28): the system "create document" picker asks where to
  save, and the file is streamed to the chosen document.
- One export runs at a time; a second request is rejected until the first finishes. A
  failed or cancelled export deletes its partial destination. Closing the app cancels
  a pending export.

The 2.0.0 emulator run compared an exported photo with the original byte for byte
(see [verification](../releases/verification/v2.0.0-verification.md)).

## Media previews

- Files on disk (received files and history copies) are shown through Tauri's asset
  protocol. The static asset scope is empty; `allow_media_paths` adds an exact file to
  the scope only if it is a regular file with an image or video extension. Video is
  streamed with range requests rather than loaded whole.
- Thumbnails for lists and bubbles come from `get_thumbnail`, which decodes with size
  limits, caches the result in the app cache and returns the cached file's path.
- A picker `content://` URI that has not been sent yet cannot be served by the asset
  protocol. Its bytes are read through the fs plugin into an in-memory blob URL; video
  blobs are held in a size-budgeted cache and released when no view uses them.

## Foreground service

Creating the main activity starts a foreground service of type `dataSync`. It exists
to keep the process eligible to receive while the app is in the background, and it
holds a Wi-Fi multicast lock so mDNS discovery keeps working. Its ongoing notification
("LanDrop is listening") uses the low-importance channel `landrop-background-v2` with
private lock-screen visibility, and opens the app when tapped.

Android 15 and later limit how long a data-sync foreground service may run each day.
When the system signals that limit, the service stops itself; background availability
after that point is not guaranteed until the app is opened again.

## Notifications

Incoming messages and files raise a notification from Rust, not from the WebView, so
they still appear while the WebView is paused in the background. They are skipped
while the main window is focused. They use the high-importance channel
`landrop-incoming-v2` (vibration, private lock-screen visibility), are grouped, and
dismiss when tapped. The text is the sender's name plus a message preview of at most
160 characters, or a "Received ..." line for files.

Two differences from Windows:

- Tapping a notification opens the app but does not navigate to the sender's
  conversation. Conversation routing exists on Windows only (see
  [Windows notifications](windows-notifications.md)).
- These notifications do not consult the in-app **Notifications** switch. Use the
  Android notification settings for the "LanDrop incoming" channel to silence them.

On Android 13 and later the main activity requests the notification permission when
it starts without it.

## Permissions

| Permission | Why |
| --- | --- |
| `INTERNET` | The LAN listener and outgoing connections on TCP 29171 |
| `ACCESS_NETWORK_STATE`, `ACCESS_WIFI_STATE` | Detecting the active network and its address |
| `CHANGE_WIFI_MULTICAST_STATE` | The multicast lock needed for mDNS |
| `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_DATA_SYNC` | The background service above |
| `POST_NOTIFICATIONS` | Incoming and service notifications on Android 13+ |

LanDrop requests no storage, media, location or contacts permission. Reads go through
the system picker and writes through MediaStore or the document picker.

Release builds do not allow cleartext HTTP in the WebView; this manifest flag governs
the WebView's own traffic and is unrelated to the LanDrop TCP protocol, which is
plaintext on every platform.

## Window and keyboard

The activity draws edge to edge and pads the content view for the system bars, the
display cutout and the on-screen keyboard, so the composer stays above the keyboard.
Desktop-only features are absent on Android: tray icon, global shortcut, window-state
restore, the updater, and the Windows firewall helper.

## Tailscale

A phone accepts LanDrop connections that arrive through its own Tailscale tunnel and
remembers devices that have reached it that way. Mobile Tailscale apps expose no peer
list, so a phone cannot enumerate the tailnet on its own. The rules and limits are in
[Tailscale discovery](tailscale-discovery.md) and the user-facing steps in the
[Tailscale guide](../guides/tailscale.md).

## 16 KB page size

Android requires native libraries to be loadable on devices with 16 KB memory pages.
The Cargo configuration for the arm64 Android target passes the linker flags for
16 KB segment alignment, and the release pipeline checks the ELF segments of every
packaged arm64 library and the ZIP alignment of the APK. The build command and the
gates are described in the [release process](../release/process.md).

## Known limits

- Testing is emulator-only, at the owner's request: two API 36 x86_64 emulators running
  the arm64 build through translation. Physical phones, native arm64 hardware and
  16 KB-page devices have not been exercised. See the
  [1.8.2](../releases/verification/v1.8.2-verification.md) and
  [2.0.0](../releases/verification/v2.0.0-verification.md) records. The Tailscale-on-phone
  behaviour added in 2.0.1 has no verification record.
- No migration from the pre-1.8.2 Android app.
- Picked files are staged through memory, as described above.
- No conversation routing from notifications, and no in-app updater.
- Android TV is launcher metadata only.
