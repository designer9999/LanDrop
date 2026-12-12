/**
 * Reading what was saved, at startup: the small snapshot in app-state.json
 * (devices, read markers, settings) and the message history database. The
 * two are read independently.
 *
 * A snapshot that cannot be read right now (the file is locked) is not
 * written for the rest of the session, so good settings are not replaced.
 * One that cannot be parsed reads as nothing saved, and the next save
 * replaces it. A damaged history database has been reset by the backend,
 * which says so once; one that cannot be opened is not written this session.
 */
import type { HistoryWriter } from "$lib/persistence/history-writer";
import { loadPersistedAppState } from "$lib/persistence/app-store";
import { sanitizeMessages } from "$lib/persistence/sanitize";
import { hydrateAppState } from "$lib/persistence/snapshot";
import { historyLoad } from "$lib/platform/history";
import { IS_ANDROID } from "$lib/platform/platform";
import { restoreUpdateDrafts } from "$lib/platform/update-drafts";
import type { AppState } from "$lib/state/app-state.svelte";
import type { MessageEntry } from "$lib/state/model";
import { errorText } from "$lib/utils/errors";
import type { Autosave } from "./autosave.svelte";

export interface RestoreContext {
  app: AppState;
  autosave: Autosave;
  history: HistoryWriter;
  /** Show a short message to the user. */
  notify: (message: string) => void;
  /** Throws when the app was torn down while a step was waiting. */
  alive: () => void;
}

export async function restoreSavedState({
  app,
  autosave,
  history,
  notify,
  alive,
}: RestoreContext): Promise<void> {
  const { logs } = app;
  const [snapshotRead, historyRead] = await Promise.allSettled([
    loadPersistedAppState(),
    historyLoad(),
  ]);
  alive();

  // At most one notice is shown, the history's before the settings'; the log has them all.
  let notice: string | null = null;

  if (snapshotRead.status === "rejected") {
    // A failed read is not "nothing saved": saving now would replace the file.
    logs.add(
      "error",
      `Settings and devices could not be read: ${errorText(snapshotRead.reason)}. Nothing is saved in this session, so app-state.json stays as it is.`,
    );
    notice = "Couldn't read your settings and devices, so they won't be saved this session.";
  }

  let messages: MessageEntry[] = [];
  if (historyRead.status === "fulfilled") {
    messages = sanitizeMessages(historyRead.value.messages);
    if (historyRead.value.reset) {
      logs.add("error", "The message history was damaged and has been reset.");
      notice = "Message history was damaged and has been reset.";
    }
  } else {
    logs.add(
      "error",
      `${errorText(historyRead.reason)}. Messages are not saved in this session, and the history file is left as it is.`,
    );
    notice = "Couldn't open your message history — new messages won't be saved this session";
  }

  hydrateAppState(app, snapshotRead.status === "fulfilled" ? snapshotRead.value : null, messages);
  if (IS_ANDROID && snapshotRead.status === "fulfilled" && historyRead.status === "fulfilled") {
    try {
      await restoreUpdateDrafts(app);
    } catch (error) {
      logs.add("error", `Couldn't restore update drafts: ${errorText(error)}`);
      notice ??= "Couldn't restore your drafts. Reopen LanDrop to try again.";
    }
    alive();
  }
  if (historyRead.status === "fulfilled") history.begin();
  autosave.begin(snapshotRead.status === "fulfilled");
  if (notice) notify(notice);
}
