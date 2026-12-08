/**
 * Reading what was saved, at startup: the small snapshot in app-state.json
 * (devices, read markers, settings) and the message history database. The
 * two are read independently, and each that cannot be read is left exactly
 * as it is: nothing is written to it for the rest of the session.
 *
 * A snapshot from before version 3 still holds the messages. They move into
 * the history database once, in this order:
 *   1. history_import_legacy with the snapshot's messages (it never replaces
 *      a stored message);
 *   2. history_load again, and every one of them must be in it;
 *   3. app-state.json is copied to app-state.v2.backup.json (never replaced);
 *   4. only then is the snapshot written in the new format, without messages.
 * When a step fails, the file stays as it is and the move is tried again at
 * the next start; the messages are still shown in this session.
 */
import type { HistoryWriter } from "$lib/persistence/history-writer";
import { loadPersistedAppState } from "$lib/persistence/app-store";
import { isStorable, sanitizeMessages } from "$lib/persistence/sanitize";
import {
  clearLegacyState,
  hydrateAppState,
  isOlderSnapshot,
  loadLegacyState,
  snapshotMessages,
} from "$lib/persistence/snapshot";
import { errorCode } from "$lib/platform/bridge";
import {
  backupAppStateFile,
  historyApply,
  historyImportLegacy,
  historyLoad,
  quarantineAppStateFile,
} from "$lib/platform/history";
import type { AppState } from "$lib/state/app-state.svelte";
import type { MessageEntry, PersistedAppState } from "$lib/state/model";
import type { SnackbarAction } from "$lib/state/snackbar.svelte";
import { errorText } from "$lib/utils/errors";
import type { Autosave } from "./autosave.svelte";

export interface RestoreContext {
  app: AppState;
  autosave: Autosave;
  history: HistoryWriter;
  /** Show a short message to the user, with an action when it offers one. */
  notify: (message: string, action?: SnackbarAction) => void;
  /** Start the app again from what is stored (reload the page). */
  reload: () => void;
  /** Throws when the app was torn down while a step was waiting. */
  alive: () => void;
}

/** A message for the user; only the most important one found is shown, the log has them all. */
interface Notice {
  rank: number;
  message: string;
  action?: SnackbarAction;
}

export async function restoreSavedState(context: RestoreContext): Promise<void> {
  const { app, autosave, history, alive } = context;
  const { logs } = app;
  const notices: Notice[] = [];

  const [snapshotRead, historyRead] = await Promise.allSettled([
    loadPersistedAppState(),
    historyLoad(),
  ]);
  alive();

  // ── The snapshot: devices, read markers, settings ──
  let snapshot: PersistedAppState | null = null;
  let fromLocalStorage = false;
  if (snapshotRead.status === "fulfilled") {
    snapshot = snapshotRead.value;
    if (!snapshot) {
      // A first run; LanDrop 1.x may have left its state in localStorage.
      snapshot = loadLegacyState();
      fromLocalStorage = snapshot !== null;
    }
  } else {
    // A failed read is not "nothing saved": saving now would replace the file.
    logs.add(
      "error",
      `Settings and devices could not be read: ${errorText(snapshotRead.reason)}. Nothing is saved in this session, so app-state.json stays as it is.`,
    );
  }

  // ── The message history ──
  let stored: MessageEntry[] = [];
  if (historyRead.status === "fulfilled") {
    stored = sanitizeMessages(historyRead.value.messages);
    const aside = historyRead.value.quarantined;
    if (aside) {
      logs.add(
        "error",
        `The message history was damaged. It was moved aside to ${aside}, and a new one was started.`,
      );
      notices.push({
        rank: 2,
        message: "Your message history was damaged and has been set aside. A new one was started.",
      });
    }
  } else {
    logs.add(
      "error",
      `${errorText(historyRead.reason)}. Messages are not saved in this session, and the history file is left as it is.`,
    );
    notices.push({
      rank: 3,
      message: "Couldn't open your message history — new messages won't be saved this session",
    });
  }
  const historyOpen = historyRead.status === "fulfilled";

  // ── Messages an older snapshot still holds ──
  const legacy = snapshot ? snapshotMessages(snapshot) : [];
  let messages = stored;
  let moved = legacy.length === 0;
  let everyMessageMoved = true;
  if (legacy.length > 0 && historyOpen) {
    try {
      const imported = await importLegacyMessages(legacy);
      messages = imported.messages;
      moved = true;
      everyMessageMoved = imported.skipped === 0;
      logs.add(
        "info",
        `The ${legacy.length - imported.skipped} messages of the old state are in the message history.`,
      );
      if (!everyMessageMoved) {
        logs.add(
          "warn",
          `${imported.skipped} saved messages are larger than the message history accepts. They were not moved, and stay in the backup of the old state.`,
        );
      }
    } catch (error) {
      logs.add(
        "error",
        `Saved messages could not be moved into the message history: ${errorText(error)}. The old state is left as it is, and the move is tried again at the next start.`,
      );
      notices.push({
        rank: 2,
        message:
          "Couldn't move your saved messages to the new history. They stay where they were for now.",
      });
    }
    alive();
  }
  // Not moved: shown all the same, from where they still are.
  if (!moved) messages = mergeHistories(stored, legacy);

  hydrateAppState(app, snapshot, messages);
  if (historyOpen) history.begin();

  // ── Writing the snapshot from now on ──
  // Only when it was read, its messages are safely in the history, and an
  // older file has been backed up.
  let writable = snapshotRead.status === "fulfilled" && moved;
  const older = snapshot !== null && isOlderSnapshot(snapshot);
  if (writable && older && !fromLocalStorage) {
    try {
      if (await backupAppStateFile()) {
        logs.add("info", "Kept a copy of the old app-state.json as app-state.v2.backup.json.");
      }
    } catch (error) {
      writable = false;
      logs.add(
        "error",
        `app-state.json could not be backed up, so it is not rewritten in this session: ${errorText(error)}`,
      );
      notices.push({
        rank: 1,
        message: "Couldn't back up your settings, so changes to them won't be saved this session",
      });
    }
    alive();
  }
  autosave.begin(writable);
  if (writable && older) {
    // Written now rather than at the next change, so the messages leave the
    // old state at a known moment: after the move was verified and the backup taken.
    try {
      await autosave.flush();
      if (fromLocalStorage && everyMessageMoved) clearLegacyState();
    } catch (error) {
      logs.add(
        "warn",
        `Could not save the state in its new format yet; the old copy is kept: ${errorText(error)}`,
      );
    }
    alive();
  }

  if (snapshotRead.status === "rejected") {
    // Safe only once their move out of a version 2 file has run: until then
    // the file that cannot be read may be the one that holds them.
    const messagesSafe = historyRead.status === "fulfilled" && historyRead.value.imported;
    notices.push({
      rank: 4,
      message: messagesSafe
        ? "Couldn't read your settings and devices, so they won't be saved this session. Your messages are safe."
        : "Couldn't read your settings and devices, so they won't be saved this session.",
      action: { label: "Reset", run: () => void resetUnreadableState(context) },
    });
  }
  const shown = notices.reduce<Notice | null>(
    (top, notice) => (top && top.rank >= notice.rank ? top : notice),
    null,
  );
  if (shown) context.notify(shown.message, shown.action);
}

/**
 * Move the messages of an older snapshot into the history database, and prove
 * they arrived: every one of them must be in what history_load returns next.
 * Resolves with the history as it is stored then. Rejects otherwise, and then
 * nothing may be dropped from the snapshot.
 */
async function importLegacyMessages(
  legacy: readonly MessageEntry[],
): Promise<{ messages: MessageEntry[]; skipped: number }> {
  // The database refuses the whole import for one message outside its bounds.
  const storable = legacy.filter(isStorable);
  const outcome = await historyImportLegacy(storable);
  let stored = sanitizeMessages((await historyLoad()).messages);
  let missing = missingFrom(stored, storable);
  if (missing.length > 0 && outcome.alreadyImported) {
    // The import ran in an earlier session, and an older LanDrop saved these
    // to the file since. Only ids that are not stored are sent, so nothing
    // stored is replaced.
    await historyApply(missing, []);
    stored = sanitizeMessages((await historyLoad()).messages);
    missing = missingFrom(stored, storable);
  }
  if (missing.length > 0) {
    throw new Error(
      `${missing.length} of ${storable.length} messages were not in the history after the import`,
    );
  }
  return { messages: stored, skipped: legacy.length - storable.length };
}

function missingFrom(
  stored: readonly MessageEntry[],
  expected: readonly MessageEntry[],
): MessageEntry[] {
  const ids = new Set(stored.map((message) => message.id));
  return expected.filter((message) => !ids.has(message.id));
}

/** Both histories, each message once, oldest first. */
function mergeHistories(
  stored: readonly MessageEntry[],
  legacy: readonly MessageEntry[],
): MessageEntry[] {
  if (stored.length === 0) return [...legacy];
  const ids = new Set(stored.map((message) => message.id));
  return [...stored, ...legacy.filter((message) => !ids.has(message.id))].sort((a, b) =>
    a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0,
  );
}

/**
 * The way out of an unreadable app-state.json: move it aside (it is kept,
 * never deleted) and start again, with default settings and the devices the
 * history names. The messages are in the history database.
 */
async function resetUnreadableState({
  app,
  history,
  notify,
  reload,
}: RestoreContext): Promise<void> {
  try {
    const aside = await quarantineAppStateFile();
    app.logs.add(
      "warn",
      aside
        ? `Moved the unreadable app-state.json aside to ${aside}.`
        : "app-state.json is no longer there; starting with default settings.",
    );
  } catch (error) {
    // Readable after all (it was locked for a moment, or was mended): starting again reads it.
    if (errorCode(error) !== "invalid_input") {
      app.logs.add("error", `Could not move app-state.json aside: ${errorText(error)}`);
      notify(`Couldn't reset your settings: ${errorText(error)}`);
      return;
    }
    app.logs.add("info", "app-state.json can be read now; starting again to read it.");
  }
  // Messages still waiting to be written go first.
  await history.flush().catch(() => {});
  reload();
}
