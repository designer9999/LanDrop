/**
 * The saved form of the app state: what is written to app-state.json, and how
 * a saved snapshot is read back in. Messages are not in the snapshot: the
 * history database keeps them.
 */
import type { AppState } from "$lib/state/app-state.svelte";
import { PERSISTED_STATE_VERSION } from "$lib/state/model";
import type { MessageEntry, PersistedAppState } from "$lib/state/model";
import { devicesForPersistence, normalizeHydratedDevices, sanitizeLastRead } from "./sanitize";

/**
 * The state as it is saved. It reads nothing of the message list, so the
 * autosave that follows it does not run for a change to messages alone.
 */
export function exportAppState(app: AppState): PersistedAppState {
  return {
    version: PERSISTED_STATE_VERSION,
    devices: devicesForPersistence(app.devices.all),
    activeDeviceId: null,
    lastReadAt: app.readMarkers.lastReadAt,
    autoUpdate: app.settings.autoUpdate,
    notificationsEnabled: app.settings.notificationsEnabled,
    popOnReceive: app.settings.popOnReceive,
    // Receive routing (outFolder/sortByDate) lives in Rust's
    // receive_folders.json — never persisted on the frontend side.
    receiveOptions: {},
    hotkeys: app.settings.hotkeys,
  };
}

/**
 * Without saved read markers (no snapshot, or one that could not be used),
 * treat everything already stored as read instead of flooding the badge.
 */
function readUpToLatest(messages: readonly MessageEntry[]): Record<string, string> {
  const latest: Record<string, string> = {};
  for (const message of messages) {
    if (!latest[message.peerId] || message.timestamp > latest[message.peerId]) {
      latest[message.peerId] = message.timestamp;
    }
  }
  return latest;
}

/**
 * Replace the app state with what was saved: a snapshot (null when there is
 * none, or it could not be read) and the stored messages, which are already
 * validated. Only a snapshot of the current version is used; any other reads
 * as none, so everything falls back to the defaults. Everything in the
 * snapshot is validated here.
 */
export function hydrateAppState(
  app: AppState,
  saved: PersistedAppState | null,
  messages: readonly MessageEntry[],
): void {
  const snapshot = saved?.version === PERSISTED_STATE_VERSION ? saved : null;
  app.devices.restore(normalizeHydratedDevices(snapshot?.devices, messages));
  // A saved conversation does not establish current availability.
  app.activeDeviceId = null;
  app.messageSearch = "";
  app.messages.restore(messages);
  app.readMarkers.restore(
    snapshot?.lastReadAt === undefined
      ? readUpToLatest(messages)
      : sanitizeLastRead(snapshot.lastReadAt),
  );
  // outFolder/sortByDate are owned by the Rust backend; a copy in the
  // snapshot is dropped.
  app.settings.restore(snapshot ?? {});
}
