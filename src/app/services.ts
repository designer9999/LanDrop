/**
 * The long-lived objects of the app and how they are connected to each other.
 * Nothing here starts anything: see bootstrap.ts for the startup sequence.
 */
import { ChatController } from "$lib/chat/chat-controller";
import { savePersistedAppState } from "$lib/persistence/app-store";
import { exportAppState } from "$lib/persistence/snapshot";
import { deleteHistoryFiles } from "$lib/platform/files";
import { getAppState, type AppState } from "$lib/state/app-state.svelte";
import { notify } from "$lib/state/snackbar.svelte";
import { getUpdaterState, type UpdaterState } from "$lib/state/updater-state.svelte";
import { Autosave } from "./autosave.svelte";
import { platformChatPorts } from "./chat-ports";

export interface AppServices {
  app: AppState;
  updater: UpdaterState;
  controller: ChatController;
  autosave: Autosave;
}

export function createServices(): AppServices {
  const app = getAppState();
  const updater = getUpdaterState();

  const controller = new ChatController(
    app,
    platformChatPorts({
      notice: notify,
      updateInProgress: () => updater.phase === "downloading" || updater.phase === "installing",
    }),
  );

  const autosave = new Autosave({
    snapshot: () => exportAppState(app),
    save: savePersistedAppState,
    onError: (error) => app.logs.add("error", `Could not save history: ${error}`),
  });

  // App-owned copies of sent media go when the last message showing them does.
  app.messages.onFilesUnreferenced = (paths) => void deleteHistoryFiles(paths);

  updater.connect({
    blockedReason: () => {
      if (controller.transfers.busy) {
        return "Wait for file and message transfers to finish before updating.";
      }
      if (app.drafts.hasAny) return "Send or clear your drafts and attached files before updating.";
      return "";
    },
    // The installer closes the app: what is in memory has to be on disk first.
    prepareToExit: () => autosave.flush(),
  });

  return { app, updater, controller, autosave };
}
