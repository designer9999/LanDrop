/**
 * The long-lived objects of the app and how they are connected to each other.
 * Nothing here starts anything: see bootstrap.ts for the startup sequence.
 */
import { ChatController } from "$lib/chat/chat-controller";
import { savePersistedAppState } from "$lib/persistence/app-store";
import { HistoryWriter } from "$lib/persistence/history-writer";
import { exportAppState } from "$lib/persistence/snapshot";
import { deleteHistoryFiles } from "$lib/platform/files";
import { historyApply } from "$lib/platform/history";
import { IS_ANDROID } from "$lib/platform/platform";
import { saveUpdateDrafts } from "$lib/platform/update-drafts";
import { getAppState, type AppState } from "$lib/state/app-state.svelte";
import { notify } from "$lib/state/snackbar.svelte";
import { getUpdaterState, type UpdaterState } from "$lib/state/updater-state.svelte";
import { errorText } from "$lib/utils/errors";
import { Autosave } from "./autosave.svelte";
import { platformChatPorts } from "./chat-ports";

export interface AppServices {
  app: AppState;
  updater: UpdaterState;
  controller: ChatController;
  /** The small snapshot: devices, read markers, settings. */
  autosave: Autosave;
  /** The message history database. */
  history: HistoryWriter;
}

export function createServices(): AppServices {
  const app = getAppState();
  const updater = getUpdaterState();

  const controller = new ChatController(
    app,
    platformChatPorts({
      notice: notify,
      updateInProgress: () => updater.phase === "installing",
    }),
  );

  const autosave = new Autosave({
    snapshot: () => exportAppState(app),
    save: savePersistedAppState,
    onError: (error) => {
      app.logs.add("error", `Could not save settings: ${errorText(error)}`);
      notify("Settings couldn't be saved. Check storage space and try again.");
    },
  });

  const history = new HistoryWriter({
    apply: historyApply,
    onError: (error, attempt) => {
      app.logs.add(
        "error",
        `Could not save messages (attempt ${attempt}): ${errorText(error)}. They are kept and saved again shortly.`,
      );
      if (attempt === 1) notify("Couldn't save new messages yet — trying again");
    },
    onRecovered: () => app.logs.add("info", "Messages are being saved again."),
    onUnstorable: (message) => {
      app.logs.add(
        "error",
        `Message ${message.id} is larger than the message history accepts. It is shown until LanDrop closes, but not saved.`,
      );
      notify("A message is too large to save. It stays visible until LanDrop closes.");
    },
  });
  // Every change to the message list, as it happens.
  app.messages.onChanged = (previous, next) => history.record(previous, next);

  // App-owned copies of sent media, and voice notes, go when the last message
  // showing them does; a recording removed from a draft unsent goes at once.
  app.messages.onFilesUnreferenced = (paths) => void deleteHistoryFiles(paths);
  app.drafts.onFilesDiscarded = (paths) => app.messages.releaseUnshown(paths);

  updater.connect({
    blockedReason: () => {
      if (!autosave.ready || !history.ready) {
        return "Reopen LanDrop when settings and messages can be saved safely.";
      }
      if (controller.transfers.busy) {
        return "Wait for file and message transfers to finish before updating.";
      }
      if (controller.voice.recorder.engaged) {
        return "Send or delete your voice message before updating.";
      }
      if (app.drafts.preparingAttachments) return "Finish choosing attachments before updating.";
      if (!IS_ANDROID && app.drafts.hasAny)
        return "Send or clear your drafts and attached files before updating.";
      return "";
    },
    // The installer closes the app: what is in memory has to be on disk first.
    prepareToExit: async () => {
      await Promise.all([autosave.flush(), history.flush()]);
      if (IS_ANDROID) return saveUpdateDrafts(app.drafts);
    },
  });

  return { app, updater, controller, autosave, history };
}
