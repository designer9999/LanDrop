/**
 * The saved form of the app state: what is written to app-state.json, how a
 * saved snapshot is read back in, and the one-time migration from the
 * localStorage keys of LanDrop 1.x. Messages are not in the snapshot since
 * version 3: the history database keeps them (src/app/restore.ts moves an
 * older snapshot's messages there once).
 */
import type { AppState } from "$lib/state/app-state.svelte";
import { DEFAULT_HOTKEYS, PERSISTED_STATE_VERSION } from "$lib/state/model";
import type {
  DiscoveredDevice,
  HotkeySettings,
  MessageEntry,
  PersistedAppState,
  ReceiveOptions,
} from "$lib/state/model";
import {
  devicesForPersistence,
  normalizeHydratedDevices,
  sanitizeLastRead,
  sanitizeMessages,
} from "./sanitize";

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
    notificationsEnabled: app.settings.notificationsEnabled,
    popOnReceive: app.settings.popOnReceive,
    // Receive routing (outFolder/sortByDate) lives in Rust's
    // receive_folders.json — never persisted on the frontend side.
    receiveOptions: {},
    hotkeys: app.settings.hotkeys,
  };
}

/**
 * The messages a snapshot from before version 3 still holds, validated: what
 * the one-time import moves into the history database. Empty when it holds
 * none. Validated once, so that a message given an id here keeps it.
 */
export function snapshotMessages(snapshot: PersistedAppState): MessageEntry[] {
  return sanitizeMessages(snapshot.messages);
}

/** Whether a snapshot is older than the format written now: its file is backed up before it is first rewritten. */
export function isOlderSnapshot(snapshot: PersistedAppState): boolean {
  return !(typeof snapshot.version === "number" && snapshot.version >= PERSISTED_STATE_VERSION);
}

/**
 * History saved by LanDrop 1.8 has no read markers; treat everything already
 * stored as read instead of flooding the badge with old messages.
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
 * validated. Everything in the snapshot is validated here.
 */
export function hydrateAppState(
  app: AppState,
  snapshot: PersistedAppState | null,
  messages: readonly MessageEntry[],
): void {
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
  // outFolder/sortByDate are owned by the Rust backend; any stale copies
  // carried in older snapshots are dropped.
  app.settings.restore(snapshot ?? {});
}

// ── LanDrop 1.x kept its state in localStorage ──

const DEVICES_KEY = "landrop-devices";
const ACTIVE_DEVICE_KEY = "landrop-active-device";
const MESSAGES_KEY = "landrop-messages";
const ACTIVITY_KEY = "landrop-activity";
const SETTINGS_KEY = "landrop-settings";
const RECEIVE_KEY = "landrop-receive-options";
const HOTKEYS_KEY = "landrop-hotkeys";

type LegacyStorage = Pick<Storage, "getItem" | "removeItem">;

/** The page's localStorage, or null where there is none (tests, a locked-down webview). */
function browserStorage(): LegacyStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readString(storage: LegacyStorage, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function readObject<T>(storage: LegacyStorage, key: string, fallback: T): T {
  try {
    const raw = storage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
}

function readArray<T>(storage: LegacyStorage, key: string): T[] {
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

/** The state LanDrop 1.x left in localStorage, as a snapshot; null when there is none. */
export function loadLegacyState(
  storage: LegacyStorage | null = browserStorage(),
): PersistedAppState | null {
  if (!storage) return null;
  const devices = readArray<DiscoveredDevice>(storage, DEVICES_KEY);
  const activeDeviceId = readString(storage, ACTIVE_DEVICE_KEY);
  const messages = readArray<MessageEntry>(storage, MESSAGES_KEY);
  const settings = readObject<{ n: boolean; pop: boolean }>(storage, SETTINGS_KEY, {
    n: true,
    pop: false,
  });
  const receiveOptions = readObject<ReceiveOptions>(storage, RECEIVE_KEY, {});
  const hotkeys = readObject<HotkeySettings>(storage, HOTKEYS_KEY, DEFAULT_HOTKEYS);

  const hasLegacyState =
    devices.length > 0 ||
    messages.length > 0 ||
    activeDeviceId !== null ||
    readString(storage, SETTINGS_KEY) !== null ||
    readString(storage, RECEIVE_KEY) !== null ||
    readString(storage, HOTKEYS_KEY) !== null;

  if (!hasLegacyState) return null;

  return {
    version: 1,
    devices,
    activeDeviceId,
    messages: sanitizeMessages(messages),
    notificationsEnabled: settings.n,
    popOnReceive: settings.pop,
    receiveOptions,
    hotkeys,
  };
}

/** Remove the 1.x keys once their content has been saved in the new place. */
export function clearLegacyState(storage: LegacyStorage | null = browserStorage()): void {
  if (!storage) return;
  try {
    for (const key of [
      DEVICES_KEY,
      ACTIVE_DEVICE_KEY,
      MESSAGES_KEY,
      ACTIVITY_KEY,
      SETTINGS_KEY,
      RECEIVE_KEY,
      HOTKEYS_KEY,
    ]) {
      storage.removeItem(key);
    }
  } catch {
    // Nothing depends on the old keys being gone.
  }
}
