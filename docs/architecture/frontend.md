# Frontend

A map of `src/` for a new contributor: where things live and how data moves. The
frontend is Svelte 5 (runes) and TypeScript, built by Vite, styled with Tailwind on
the design-system tokens described in [UI conventions](ui-conventions.md). It talks to
the Rust backend only through Tauri commands and events; that contract is in
[protocol.md](protocol.md#command-and-event-contract), and the backend's side in
[backend.md](backend.md).

## Layout

| Path | Holds |
| --- | --- |
| `main.ts` | Mounts the app, or in development the `?gallery` or `?demo` page |
| `App.svelte` | Adaptive panes, navigation, global key handling, native drops and overlays |
| `app.css` | Tailwind mapped onto the tokens, composite utilities, document styles |
| `app/` | What the app does around its screens: startup, saving, hotkeys, update checks, the title bar, the drawer |
| `features/` | Screens and their parts: `chat/` (message list, bubbles, composer, viewer), `conversations/`, `peers/`, `settings/`, `transfer/` (drop overlay) |
| `lib/state/` | The app state: one root over slices |
| `lib/chat/` | Conversation logic: sending, receiving, progress, notifications, voice notes, pure reducers |
| `lib/persistence/` | Reading and writing the settings snapshot and the history |
| `lib/platform/` | Every call into the backend and the platform, one module per area |
| `lib/audio/` | The voice recorder, the player and the waveform |
| `lib/design/` | The tokens, the generator of `tokens.css`, and the token tests |
| `lib/theme/` | Dynamic colour from a seed, and the saved theme |
| `lib/ui/` | Design-system primitives and their helpers (overlay stack, menus, tooltips, focus) |
| `lib/utils/` | Small pure helpers: file names and types, shortcuts, peers, errors |
| `dev/` | Development only: the gallery and the demo; never in a production build |

Tests sit beside the code they test (`*.test.ts`) and run in Node without a DOM, so
logic that needs testing lives in plain TypeScript modules rather than in components.

## State

`lib/state/app-state.svelte.ts` is the root store. It composes slices — `devices`,
`messages`, `drafts`, `readMarkers`, `settings`, `logs` — and owns what spans them:
the open view and conversation, search, the conversation list and the actions that
touch more than one slice. Components get it with `getAppState()`.

- `messages` is the whole message list. It is replaced, never mutated: the reducers
  in `lib/chat/message-reducers.ts` return a new array when something changed and the
  same array otherwise, and keep every unchanged message as the same object. Every
  change passes through one method, which reports the previous and the next list to
  whoever listens (the history writer) and releases app-owned media files that no
  message shows any more.
- `drafts` holds one draft per conversation (text, attachments, reply or edit
  target) in memory until quit. Android [preserves drafts across in-app updates](android.md#preserving-drafts). A draft with no recipient waits for explicit
  selection. Discovery and notifications cannot assign it. Removing an edit or
  reply target restores the previous draft or clears the invalid quote.
- The regular conversation list is derived independently of the draft text. A
  second pass keeps offline devices with an unsent draft accessible. Returning
  to the list explicitly suspends automatic selection until a device is chosen.
- Values computed from state are `$derived`; arrays that are replaced wholesale are
  `$state.raw`.

## Startup

`app/bootstrap.ts` runs the sequence; `app/services.ts` builds the long-lived objects
it uses (the chat controller, the autosave, the history writer, the updater).

1. `app/restore.ts` reads `app-state.json` and the history database side by side
   and hydrates the state. A snapshot of another version, or one that cannot be
   parsed, gives the defaults. A file that cannot be read right now is not saved over
   for the session. The content area stays empty until this is done (`restored` in the
   app state): an app without conversations is a new one only then, and gets the welcome
   card.
2. Listeners for notification clicks and every backend event are registered.
3. The status and the receive folders are read.
4. `start_lan_service` starts discovery. If it cannot (the port is taken), the
   listeners stay and the reason is shown where the devices would be, with
   **Try again**.
5. Received attachments whose saved path no longer exists are re-linked to the
   current receive folder, in one change.

## Sending and receiving

`lib/chat/chat-controller.ts` is the one object the screens talk to about a
conversation. It wires four parts, all tested through an injected `ChatPorts`
interface (`lib/chat/ports.ts`; the real ports are `app/chat-ports.ts`):

| Part | Does |
| --- | --- |
| `outbox.ts` | Sends the draft, retries (same message ID), forwards, cancels, and sends edits, deletions and reactions. Each action shows at once; delivery settles on the message |
| `inbox.ts` | Applies incoming texts, file batches, edits, deletions and reactions; merges a caption and its files, and a retry, by sender and message ID |
| `progress-tracker.svelte.ts` | Follows `lan_transfer_progress` per message and counts active transfers |
| `notifier.ts` | Chime, native notification and window pop-up, by the notification settings |

`voice-notes.ts` decides where a recording goes (sent, kept as a draft, discarded);
`lib/audio/recorder.svelte.ts` holds the one recorder, and `app/voice-guard.svelte.ts`
stops a recording that leaves the screen and keeps it as a draft.

A send goes: composer → outbox → `lib/platform/lan.ts` → `invokeCommand` → backend.
On Android, picked `content://` files are staged first (`lib/platform/android.ts`).
Incoming traffic goes: backend event → `lib/platform/events.ts` → inbox → state.

## Talking to the backend

Everything goes through `lib/platform/`. `bridge.ts` exports `invokeCommand`, which
every module uses: a command that fails rejects with a `BridgeError` whose `code` is
the backend's stable error code (or `unknown`), and callers match on codes, never on
message text. `events.ts` gives typed subscriptions to the backend's events, and
`types.ts` holds the payload types. Other modules cover one area each: `lan`,
`history`, `files`, `media` (asset URLs, thumbnails, the content-URI blob cache),
`clipboard`, `notifications`, `settings`, `shortcuts`, `window` and `platform`
(desktop or mobile, from the user agent).

## Saving

- The backend owns device name and receive routing. It publishes changes only
  after an atomic write succeeds. The UI retains the existing value on error.
- **Settings snapshot.** `app/autosave.svelte.ts` writes the snapshot that
  `lib/persistence/snapshot.ts` exports (devices, read markers, notification settings,
  hotkeys) through the store plugin (`lib/persistence/app-store.ts`), shortly after a
  change and at once on blur, hide and close. It reads nothing of the message list, so
  a new message does not rewrite it.
- **History.** `lib/persistence/history-writer.ts` turns each pair of message lists
  into upserts and deletes by object identity (`history-diff.ts`), gathers them for
  250 ms, writes them with `history_apply` one transaction at a time and retries with
  backoff. Everything read back from storage is validated by `sanitize.ts`.

File locations and recovery are in [storage.md](storage.md).

## Rendering a conversation

`features/chat/MessageList.svelte` renders a window of the newest 50 messages, the ones
in view first and the others once those are painted. It adds 30 at a time as the reader
nears either end, letting the far end go past 300
(`render-window.ts`, anchored by message ID so nothing jumps);
search, reveal, jump-to-latest, the unread divider and keyboard focus reach any
message. The quick actions beside a bubble are made when the pointer or the keyboard
reaches its row. `lib/chat/timeline.ts` lays out date separators, the unread divider and
bubble grouping. Message text is tokenised by `lib/chat/rich-text.ts` into plain text,
links and code and rendered without HTML, so a peer cannot inject markup; search
marks matches as text segments. Keyboard movement between messages is in `roving.ts`.

## Development-only pages

`?gallery` (`dev/Gallery.svelte`) shows every primitive; `?demo` (`dev/demo/`) runs the
real app on a mocked backend with seeded conversations, including an in-memory history
database. Both are imported only when `import.meta.env.DEV` is true; the demo also in a
`vite build --mode demo`, which the [speed check](../../CONTRIBUTING.md#speed) clicks
through. Neither is in a production build. Their URL parameters are listed in [CONTRIBUTING.md](../../CONTRIBUTING.md#development-only-pages).
