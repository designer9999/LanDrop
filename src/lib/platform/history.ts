/**
 * The message history the backend keeps (src-tauri/src/store): one SQLite
 * database, one row per message. What the history returns is untrusted JSON;
 * the caller sanitizes it.
 */
import { BridgeError, invokeCommand } from "./bridge";

export interface HistoryLoad {
  /** Every stored message, oldest first. */
  messages: unknown[];
  /** The database was damaged and has been reset; the user must be told. Reported once. */
  reset: boolean;
}

/** Every stored message. Rejects (code `storage`) when the database cannot be opened or read. */
export async function historyLoad(): Promise<HistoryLoad> {
  const loaded = await invokeCommand<HistoryLoad | null>("history_load");
  if (!loaded || !Array.isArray(loaded.messages)) {
    throw new BridgeError("internal", "The message history answered with something else");
  }
  return { messages: loaded.messages, reset: loaded.reset === true };
}

/** One transaction: `deletes` removed, then `upserts` stored. All or nothing. */
export async function historyApply(
  upserts: readonly object[],
  deletes: readonly string[],
): Promise<void> {
  await invokeCommand("history_apply", { upserts, deletes });
}
