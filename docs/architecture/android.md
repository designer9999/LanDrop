# Android

How the Android build differs from the desktop builds. The interface and the LAN
protocol are shared with desktop; this document covers only what is Android-specific:
identity, toolchain, storage and the file-helper plugin, the foreground service,
notifications, permissions and the window. The wire protocol is described in
[protocol.md](protocol.md), and where files live in [storage.md](storage.md).

## Identity and packaging

| Item | Value |
| --- | --- |
| Android application ID | `io.github.designer9999.landrop` |
| Desktop identifier (unchanged) | `com.landrop.app` |
| Minimum / target / compile Android API | 24 / 36 / 36 |
| Published ABI | arm64 (`landrop-android-arm64-release.apk`) |
| Device type advertised to peers | `mobile` |

The Android identifier is a platform override on top of the shared Tauri
configuration, so desktop installs, their updater trust and their saved data are not
affected by it. The application ID was replaced in 1.8.2 after the signing-key
incident; an install under the old identity is a different app to Android and is
neither upgraded nor migrated. See [SECURITY.md](../../SECURITY.md) and
[Android signing](../release/android-signing.md).

**Why API 36 and not 37.** The Tauri 2.13 template compiles against and targets API
37. Targeting 37 makes local-network access a runtime permission
(`ACCESS_LOCAL_NETWORK`) that the app would have to request and explain before it can
discover or reach any device; LanDrop does not implement that flow yet, so it stays on
36. The move is in the [backlog](../backlog.md).

The manifest also declares the Android TV launcher category and a TV banner. That is
launcher metadata only; remote-control navigation has not been tested.

## Updates

At launch and every 24 hours, the shared scheduler checks the same GitHub
`latest.json` release as desktop. The native Android plugin only downloads an
arm64 APK for a newer version with a published SHA-256 digest. It validates the
checksum, application ID, version name, increasing Android version code and
installed signing certificate before staging a private PackageInstaller session.
After a successful state flush the app can commit that session. Installer results
use an explicit, private receiver.

On Android 8 and later, **Update now** opens Android settings only if permission
is missing. Granting permission and returning continues the same attempt. The app can request an unattended self-update on Android 12 and
later. Android retains the [final approval decision](https://developer.android.com/reference/android/content/pm/PackageInstaller.SessionParams#setRequireUserAction(int)).
LanDrop handles confirmation or cancellation and keeps **Download manually** as a
fallback. Both the release origin and the package name are fixed in native code.

### Preserving drafts

For an in-app update, the frontend flushes settings and messages, then saves
nonempty drafts by recipient. The update worker streams temporary picker
and clipboard attachments into private storage. It checks existing camera and
voice files in place. A failed save prevents installation. If the draft changes,
the user cancels, or a transfer starts before commit, the worker removes the
temporary backup and any new copies. The live drafts stay in memory.

At startup the app restores the saved drafts after loading devices and history,
reconciles edits and replies, and removes the backup. No send is triggered.
Regular quits and updates performed outside LanDrop do not create this backup.

## Toolchain

The project under `src-tauri/gen/android/` follows the Tauri 2.13 template: Gradle
9.9, Android Gradle Plugin 9.5 and Kotlin 2.2, built with JDK 17 or later, Android SDK
platform 36 and NDK r27. Change these together with Tauri, not one at a time. AGP 9
creates a unit-test task for the debug variant only, so the JVM tests run as
`:app:testArm64DebugUnitTest`. Release builds are optimised by R8 with the project's
keep rules (the Tauri plugin and its command argument classes) and keep source file
names and line numbers, so a release stack trace can be decoded with the mapping file
R8 writes for that build. The build command is in
[CONTRIBUTING.md](../../CONTRIBUTING.md#build).

## Layers

```text
Svelte interface (shared)
  ├─ Rust commands (shared)             LAN service, history, staging, thumbnails, voice notes
  │    └─ read_content_uri              the bytes behind a picker content:// URI
  ├─ Tauri notification plugin          incoming-message notifications, sent from Rust
  └─ file-helper plugin (Kotlin)        camera and gallery, display names, open, export
```

The frontend decides between the desktop and mobile paths from the user agent. The
`file-helper` plugin exists only on Android and is registered by the Rust setup code
under the Android application ID.

The webview has no file-system plugin permission. The backend's `read_content_uri`
command validates the provider and uses the native-only `checkPickedUri` call to
require an explicit read grant for the individual picker URI. The file-name lookup
checks the same grant. Library access alone cannot authorise a WebView read. The fs plugin's
read command skips its scope check for URLs, so granting it would have let the webview
read any app file, including the device identity and the history.

## File helper plugin

The Android main window can call four attachment commands and four self-update commands.

| Command | Permission | What it does |
| --- | --- | --- |
| `plugin:file-helper\|pickMedia` | `file-helper:allow-pick-media` | Opens the private camera activity and returns confirmed files with their sizes and capture flags. Cancellation returns an empty list. |
| `plugin:file-helper\|getFileName` | `file-helper:allow-get-file-name` | Returns `{ name, mimeType }` for a picker `content://` URI from Android's content resolver, on a worker thread. If the provider reports no display name, one is made from the URI and MIME type (`IMG_<time>.jpg`, `VID_<time>.mp4`, `file_<time>`); the interface does the same when the command fails. |
| `plugin:file-helper\|openFile` | `file-helper:allow-open-file` | Opens one app-owned attachment in another app through the FileProvider with a read-only URI grant. |
| `plugin:file-helper\|saveToDownloads` | `file-helper:allow-save-to-downloads` | Exports one app-owned attachment to shared storage and resolves with `{ savedPath }` (the destination URI). |
| `plugin:file-helper\|checkUpdate` | `file-helper:allow-check-update` | Reads the release manifest on a worker thread. |
| `plugin:file-helper\|allowUpdates` | `file-helper:allow-update-settings` | Opens this app's installation settings. |
| `plugin:file-helper\|downloadUpdate` | `file-helper:allow-download-update` | Verifies and stages the LanDrop APK. |
| `plugin:file-helper\|installUpdate` | `file-helper:allow-install-update` | Commits the staged LanDrop upgrade. |

`openFile` and `saveToDownloads` accept a path only if, after canonicalisation, it is
a readable regular file inside one of LanDrop's four attachment roots:

| Root | Holds |
| --- | --- |
| `files/received/` | Received files, when no receive folder is configured |
| `files/media_history/` | Durable copies of files this device sent |
| `files/voice/` | Voice notes, recorded or received |
| `cache/send_cache/` | Staged copies of picked files while they are sent |

Anything else is rejected, including `..` paths and sibling directories with a similar
name; a JVM unit test covers this rule. The FileProvider
(`<applicationId>.fileprovider`, not exported) exposes the same four directories and
nothing else.

MIME types come from Android's own extension table, with a fallback for types older
releases do not know (for example `weba` and `opus`). `webm` stays video; audio-only
WebM uses `weba`. An exported history copy loses its internal `<uuid>_` prefix, so the
file in Downloads carries its original name.

The plugin is created once per process and survives activity recreation: it keeps the
application context, asks for the live activity when it has to launch one, and never
shuts down its two worker threads (one for exports, one for provider queries).

## Camera and gallery

The camera button opens a non-exported Compose activity. The [CameraX controller](https://developer.android.com/media/camera/camerax/video-capture)
uses preview and one capture mode at a time. Video sound is optional. The
viewfinder handles tap-to-focus and pinch-to-zoom. Expanding the Material sheet
releases the camera. Back first collapses the gallery, then returns to the chat
after a discard check if needed.

The horizontal strip and album grid share one ordered selection of up to 100
items. [MediaStore](https://developer.android.com/training/data-storage/shared/media)
provides metadata on a worker thread. Coil loads thumbnails for visible tiles.
The app refreshes access on resume and supports [limited access](https://developer.android.com/about/versions/14/changes/partial-photo-video-access)
and reselection. The [system photo picker](https://developer.android.com/training/data-storage/shared/photopicker)
works even when library access is denied.

**Add** streams each original into its own private directory under
`files/media_history/camera-<uuid>/` using a bounded buffer. The gallery index
stays native and the webview receives only confirmed file paths, sizes and
capture flags. Cancelling a copy or failing to read an item rolls back the batch.
Removing a captured draft asks for confirmation because the user may have no
other copy. See [media lifetime](storage.md#app-owned-media-copies).

## Sending a picked file

The **+** button uses the separate Android document picker.

1. The system picker returns `content://` URIs. The composer asks `getFileName` for
   the display name and shows the attachment with an unknown size.
2. At send time each URI is read whole through `read_content_uri` and handed to Rust
   twice, with the URL-encoded name in the `x-file-name` header:
   - `save_temp_for_send` writes the transfer copy into the app cache under
     `send_cache/<random id>/<sanitised name>`, so two picks with the same name cannot
     collide and the name on the wire stays the display name;
   - `save_history_file` writes a durable copy under
     `files/media_history/<random id>_<sanitised name>`. The message keeps this path,
     because a picker URI stops being readable after the app restarts.
3. `lan_send_files` sends the staged copies exactly as on desktop.
4. When the send ends, successful or not, `cleanup_send_cache` is called with that
   send's staged paths and removes only their staging directories. A directory that
   another send has staged and not yet started, or is sending from, is never removed,
   so two sends in flight cannot delete each other's files. The whole send cache is
   also emptied at startup.

The whole file passes through WebView memory during step 2, so staging a large file
needs at least its size in memory, and a raw request body is limited to 512 MiB.
The native camera and gallery path avoids this step.

History copies and voice notes are deleted through `delete_history_files` when no
remaining message shows them. That command deletes only regular files inside the
`media_history/` and `voice/` directories.

## Receiving, opening and exporting

With no receive folder configured (the default), received files are written to the
app's private files directory under `received/`. They are not placed in the shared
Downloads folder and are not visible to other apps until the user exports them. The
optional date sorting adds a dated subfolder below that directory. Voice notes are
received into `files/voice/` instead.

Images and videos open in the in-app viewer, and voice notes play inline. A file that
LanDrop cannot preview offers **Open**, which hands it to another app through
`openFile`. The message menu and the viewer offer **Save** for received attachments,
which calls `saveToDownloads`:

- Android 10 and later (API 29+): the file is inserted through MediaStore, images into
  `Pictures/LanDrop` and everything else into `Download/LanDrop`. The entry is marked
  pending while a worker thread streams the bytes, then published. No storage
  permission is needed.
- Android 7 to 9 (API 24 to 28): the system "create document" picker asks where to
  save, and the file is streamed to the chosen document.
- One export runs at a time; a second request is rejected until the first finishes. A
  failed or cancelled export deletes its partial destination. An export whose save
  dialog is open when the app closes for good is cancelled.

The 2.0.0 emulator run compared an exported photo with the original byte for byte
(see [verification](../releases/verification/v2.0.0-verification.md)).

## Media previews

- Files on disk (received files, history copies, voice notes) are shown and played
  through Tauri's asset protocol. The static asset scope is empty; `allow_media_paths`
  adds an exact file to the scope only if it is a regular file with an image, video or
  audio extension. Video is streamed with range requests rather than loaded whole.
- Thumbnails for lists and bubbles come from `get_thumbnail`, which decodes with size
  limits, caches the result in the app cache and returns the cached file's path.
- A picker `content://` URI that has not been sent yet cannot be served by the asset
  protocol. Its bytes are read through `read_content_uri` into a blob URL held in a
  reference-counted, byte-budgeted cache and released when no view uses it.

## Foreground service

The activity starts a foreground service of type `connectedDevice` every time it
resumes, not only at launch, so a service stopped by the user or the system comes back
when the app is opened again. The service keeps the process, and with it discovery
and transfers, alive while the app is in use but not on screen. It holds the Wi-Fi
multicast lock that mDNS needs; the visible activity holds the same lock, and it is
released only when neither needs it.

- **Type.** `connectedDevice` covers "interactions with external devices that require
  a … network connection", which is what the service does. Its Android 14+
  prerequisite is the `CHANGE_WIFI_MULTICAST_STATE` permission the app already holds.
  `dataSync`, used before, is budgeted to six hours a day from Android 15, after which
  the system stops the service and refuses to restart it. A Google Play listing would
  have to declare this use of the type.
- **Notification.** "LanDrop is listening" on the low-importance channel
  `landrop-background-v2`, with private lock-screen visibility. Tapping it opens the
  app; its **Stop** action stops the service and removes the notification.
- **Lifetime.** The service is not sticky and starts only from the visible activity.
  It stops when the task is swiped away, from **Stop**, or if the platform ever
  signals a time limit for the type. The networking lives in the Rust runtime, which
  starts with the activity, so a service recreated on its own after process death
  would advertise a listener with nothing behind it.

## Notifications

Incoming messages and files raise a notification from Rust, not from the WebView, so
they still appear while the WebView is paused in the background. They are skipped
while the main window is focused. They use the high-importance channel
`landrop-incoming-v2` (vibration, private lock-screen visibility), are grouped, and
dismiss when tapped. The text is the sender's name plus a message preview of at most
160 characters; for files "Received <name>" or "Received N items" with the true file
count, and "Voice message" for a voice note.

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
| `CHANGE_WIFI_MULTICAST_STATE` | The multicast lock needed for mDNS, and the prerequisite for a `connectedDevice` service |
| `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_CONNECTED_DEVICE` | The background service above |
| `POST_NOTIFICATIONS` | Incoming and service notifications on Android 13+ |
| `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS` | Voice notes and optional sound when recording video |
| `CAMERA` | Requested when opening the in-chat camera |
| `READ_EXTERNAL_STORAGE` through API 32, `READ_MEDIA_IMAGES` and `READ_MEDIA_VIDEO` from API 33 | Optional local gallery access after choosing **Show recent media** or **Allow access** |
| `READ_MEDIA_VISUAL_USER_SELECTED` from API 34 | Show only the items the user permits and offer **Manage access** |

Camera and microphone hardware are optional. The **+** picker requires neither
camera nor library access. Shared exports use MediaStore or the document picker.

The release WebView blocks cleartext HTTP. Separately, the native app encrypts
all transfers over [TLS 1.3](protocol.md#handshake). Signing keys and peer
bindings remain in the private data directory outside the FileProvider roots.

## Backup and device transfer

Nothing leaves the device. `allowBackup` is off, the full-backup rules (Android 11 and
older) exclude every storage domain, and the data-extraction rules (Android 12 and
later) exclude every domain from both cloud backup and device-to-device transfer.
Restoring the identity file onto a second phone would make two devices claim to be
the same peer, and the history and received media are private.

## Window and system bars

The activity draws edge to edge and pads the content view for the system bars, the
display cutout and the on-screen keyboard, so the composer stays above the keyboard.

The system bars follow the theme chosen inside the app, which is independent of the
device's light or dark setting. A small script reports the page background whenever
it changes; the window background takes that colour, and the bar icons switch between
light and dark by whichever has the higher contrast against it. The last colour is
remembered, so the next launch starts with matching bars.

Desktop-only features are absent on Android: tray icon, global shortcut, window-state
restore and the Windows firewall helper.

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
  behaviour added in 2.0.1 has no verification record, and the December 2026 changes
  (the `connectedDevice` service, voice notes, the Gradle 9 toolchain, R8 output) were
  checked by compiling, Android lint and JVM unit tests only, not on a device.
- No migration from the pre-1.8.2 Android app.
- Files selected through **+** are staged through memory and limited to 512 MiB, as described above.
- On Android 11 and older, Back finishes the activity; whether receiving continues
  with only the service left has not been checked.
- No conversation routing from notifications.
- Android TV is launcher metadata only.
