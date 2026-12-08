/**
 * The message history the backend keeps (src-tauri/src/store): one SQLite
 * database, one row per message. Also the two operations on app-state.json
 * that moving the history out of it needs. What the history returns is
 * untrusted JSON; the caller sanitizes it.
 */
import { BridgeError, invokeCommand } from "./bridge";

export interface HistoryLoad {
  /** Every stored message, oldest first. */
  messages: unknown[];
  /** Whether the one-time import from app-state.json has run. */
  imported: boolean;
  /** Where a damaged database was moved this session; the user must be told. */
  quarantined: string | null;
}

export interface ImportOutcome {
  inserted: number;
  alreadyImported: boolean;
}

export interface HistoryStats {
  count: number;
  /** Size of the database file. */
  bytes: number;
}

/** Every stored message. Rejects (code `storage`) when the database cannot be opened or read. */
export async function historyLoad(): Promise<HistoryLoad> {
  const loaded = await invokeCommand<HistoryLoad | null>("history_load");
  if (!loaded || !Array.isArray(loaded.messages)) {
    throw new BridgeError("internal", "The message history answered with something else");
  }
  return {
    messages: loaded.messages,
    imported: loaded.imported === true,
    quarantined: typeof loaded.quarantined === "string" ? loaded.quarantined : null,
  };
}

/** One transaction: `deletes` removed, then `upserts` stored. All or nothing. */
export async function historyApply(
  upserts: readonly object[],
  deletes: readonly string[],
): Promise<void> {
  await invokeCommand("history_apply", { upserts, deletes });
}

/** The one-time import of the messages app-state.json held. Never replaces a stored message. */
export async function historyImportLegacy(messages: readonly object[]): Promise<ImportOutcome> {
  return invokeCommand<ImportOutcome>("history_import_legacy", { messages });
}

export async function historyStats(): Promise<HistoryStats> {
  return invokeCommand<HistoryStats>("history_stats");
}

/** Up to `limit` messages of one conversation, oldest first: the latest, or those older than `before` (an id). */
export async function historyLoadConversation(
  peerId: string,
  before: string | null,
  limit: number,
): Promise<unknown[]> {
  return invokeCommand<unknown[]>("history_load_conversation", { peerId, before, limit });
}

/**
 * Copy app-state.json to app-state.v2.backup.json beside it, unless that
 * backup exists. Resolves with whether a copy was written.
 */
export async function backupAppStateFile(): Promise<boolean> {
  return invokeCommand<boolean>("backup_app_state_file");
}

/**
 * Move an unreadable app-state.json aside (to app-state.json.unreadable-<secs>).
 * Resolves with its new path, or null when there is no file; rejects with code
 * `invalid_input` when the file can be read after all.
 */
export async function quarantineAppStateFile(): Promise<string | null> {
  return invokeCommand<string | null>("quarantine_app_state_file");
}
