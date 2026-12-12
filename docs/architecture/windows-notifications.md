# Windows notifications and automatic updates

What LanDrop does when a message arrives or an update is available while the window
is not in front, and how a click on a Windows notification gets back to the right
place. The research behind these choices (API options, Windows servicing, sources) is
archived in [windows-experience-research.md](../archive/windows-experience-research.md).

## Principle

A notification is a navigation request. Activating one can open a conversation or the
update screen and nothing else: it cannot open a file, follow a URL, choose a download
source, or install anything. The running app controls installation separately through the
preference in **Settings → About**.

## When a notification is sent

| Trigger | Condition | Title and body | Target |
| --- | --- | --- | --- |
| Incoming message or files | Notifications enabled and the window does not have focus | Sender's name; the text or a received-files summary | The sender's conversation |
| Incoming reaction | Same | Sender's name; the reaction and a short quote | The sender's conversation |
| Update available | Manual installation and notifications enabled, once per version per session | `LanDrop <version> is available`; `View the update and choose when to install it.` | The update screen |

The in-app **Notifications** switch governs all three. The separate "show window on
receive" preference is independent of notifications. LanDrop plays its own receive
sound, so toasts are always requested silent to avoid a double sound.

On macOS and Linux the same triggers use the Tauri notification plugin after its
permission check; those notifications carry no action and no routing. Android raises
its own notifications from the backend (see [Android](android.md#notifications)).

## The toast

The frontend calls `show_native_notification` with a title, a body and a target. On
Windows the backend:

1. Validates the target. A peer target must be a non-nil UUID and is normalised to its
   canonical hyphenated form.
2. Cleans the text: control characters (other than newline and tab) and bidirectional
   override characters are removed, the title is limited to 120 characters and the body
   to 320, and an empty title is rejected. Sender names, message text and file names
   come from the network, so every value is XML-escaped before it enters the toast
   document.
3. Builds a `ToastGeneric` toast with the bundled 128 px LanDrop icon as the app logo.
   The icon is written from the binary into the app cache; a peer or the webview cannot
   supply an image path.
4. Adds one button, **Open conversation** or **View update**. The toast body and the
   button carry the same protocol URI.
5. Tags the toast with the peer ID (or `updates`) in the group `landrop`, so a newer
   notification for the same conversation replaces the older one instead of stacking,
   and sets a 24-hour expiry.
6. Shows it through the inbox WinRT toast API using the application identifier
   `com.landrop.app` as the notifier ID. If Windows reports notifications as disabled
   for the app, the command fails with that reason.

A failed notification is written to the in-app debug log. It never fails the receive
or the update check that caused it.

## Application identity and protocol registration

Protocol-activated toasts from a classic desktop app need three things, all supplied
by the NSIS installer and its LanDrop hook:

- a Start-menu shortcut whose AppUserModelID equals the notifier ID (Tauri's installer
  template sets this from the application identifier);
- a toast-activator CLSID on that shortcut, so Notification Center keeps the toast
  after the process exits. The hook writes a fixed LanDrop GUID as a CLSID-typed
  property. No COM server is registered behind it;
- the private URL scheme `landrop-notification`, registered in the installer's scope
  (per user by default) with the command `"<install dir>\landrop.exe" "%1"`.

The uninstaller removes the scheme only if it still points at the installation being
removed. A development build that was never installed has none of these, so its toasts
are not a test of installed behaviour.

## Activation

Windows starts `landrop.exe` with the URI as an argument. Only two shapes are
accepted, compared as exact strings:

```text
landrop-notification://peer/<canonical lowercase UUID>
landrop-notification://updates/
```

Query strings, fragments, extra path segments, percent-encoding, the nil UUID and
non-canonical UUID spellings are rejected. The trailing slash on the update route is
what Windows' own URI normalisation produces; a unit test round-trips both routes
through `Windows.Foundation.Uri`.

- **App already running:** the single-instance plugin hands the second launch's
  arguments to the running process, which takes at most one valid target from them.
- **App not running:** the same check runs on the process's own arguments during
  startup.

Either way the backend puts the target in a bounded queue (32 entries, oldest dropped)
under a fresh activation ID, emits `native-notification-activated`, and shows,
restores and focuses the main window.

The frontend subscribes to that event first and then drains the queue with
`take_notification_activations`. Events only wake the drain, and each activation ID is
delivered once, so a click that is seen both as an event and in the startup queue
opens once, and a later webview reload does not replay old clicks.

## Where an activation lands

- **Peer target:** opens that device's conversation if the device is still in the
  saved device list; otherwise a snackbar says the conversation is no longer in saved
  history and no device entry is created. Drafts belong to their own conversation, so
  opening another one never discards or retargets a draft. Opening a conversation does
  not make an offline device sendable.
- **Update target** opens Settings at the update details. An idle updater refreshes
  metadata so a stale notification cannot pick a release.

## Update lifecycle

After restoring preferences, the running production app checks GitHub at launch
and every 24 hours. A focus or visibility event catches up once after a missed
deadline. There is no scheduled service while the app is closed. The check in
Settings is independent and simultaneous requests share a single check.

Automatic installation defaults to on. Turning it off keeps checks and manual
installation available. A pending automatic update waits for dialogs and 15 seconds
of quiet after input, then retries locally without another download. A failed check
gets one retry when the network comes back. The next daily deadline stays the same.
Verification failures wait for a manual retry, the next launch or the next daily check.

A transfer, recording, draft, attachment picker or unreadable store prevents an
update. Sending remains available while an update downloads. LanDrop checks again
after downloading and after flushing both stores. A failed save prevents installation.

The [Tauri updater](https://v2.tauri.app/plugin/updater/) verifies desktop packages
against the embedded public key and checks the signed version against the announced version. Windows uses a quiet per-user NSIS install with
restart enabled. On other desktops the automatic path requests a relaunch after
installation, with the same safety checks. The manual path also offers **Restart now**.
Android uses the [native package installer](android.md#updates).

The update screen shows the version, the notes text carried by the update manifest,
and download progress when the server reports a size.

Tauri updater signatures prove an update matches LanDrop's updater key. They are not
Windows Authenticode or Apple notarisation; neither is configured.

## Evidence and gaps

Unit tests cover target round-trips, rejection of malformed and hostile URIs, text
cleaning and escaping, the bounded queue, construction of a real WinRT toast object
from the generated XML (without showing it), and the updater's guards, coalescing and
resource handling.

Not recorded anywhere in this repository: an acceptance run on an installed build
that confirms the toast is displayed with LanDrop's name and icon, that it persists in
Notification Center after exit, and that clicking it from a stopped app routes
correctly. Treat those as unverified.
