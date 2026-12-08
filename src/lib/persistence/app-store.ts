import { load } from "@tauri-apps/plugin-store";
import type { PersistedAppState } from "$lib/state/model";
import { errorText } from "$lib/utils/errors";

const STATE_KEY = "app-state";

let storePromise: ReturnType<typeof load> | null = null;

/**
 * Saving is allowed only once the state file has been read, or found to be
 * absent. A file that exists but could not be read is never written over.
 */
let readOutcome: "pending" | "read" | "unreadable" = "pending";

async function getStore() {
  if (!storePromise) {
    storePromise = load("app-state.json", { defaults: {}, autoSave: 250 });
  }
  return storePromise;
}

/**
 * The store plugin reports a missing file as the operating system's "not
 * found" error: code 2 everywhere, and code 3 on Windows when the folder is
 * missing. Its errors are its own plain strings, not the app backend's coded
 * errors (BridgeError), so the code can only be read from the text.
 */
function isMissingFile(error: unknown): boolean {
  return /\(os error [23]\)/.test(errorText(error));
}

/**
 * The parser's message for a file with nothing in it — what a write that was
 * interrupted right after truncating the file leaves behind. There is nothing
 * in it to protect, and refusing to save over it would never recover.
 */
function isEmptyFile(error: unknown): boolean {
  return /EOF while parsing a value at line 1 column 0/.test(errorText(error));
}

/**
 * Read the saved state. Resolves with null on a first run. Rejects when the
 * state file exists but cannot be read or parsed; saving is then refused for
 * the rest of the session so the file survives for recovery.
 */
export async function loadPersistedAppState(): Promise<PersistedAppState | null> {
  let store: Awaited<ReturnType<typeof load>> | null = null;
  try {
    store = await getStore();
    const state = await store.get<PersistedAppState>(STATE_KEY);
    if (state) {
      readOutcome = "read";
      return state;
    }
    // Nothing stored — or the store plugin failed to read the file: it swallows
    // read and parse errors when it opens a store and hands back an empty one,
    // which looks exactly like a first run. Reloading reports the real error.
    try {
      await store.reload();
    } catch (error) {
      if (!isMissingFile(error) && !isEmptyFile(error)) throw error;
    }
    readOutcome = "read";
    return (await store.get<PersistedAppState>(STATE_KEY)) ?? null;
  } catch (error) {
    readOutcome = "unreadable";
    // The plugin writes every open store back to disk when the app exits, so
    // the empty store must be released or it would replace the file anyway.
    await store?.close().catch(() => {});
    throw new Error(errorText(error), { cause: error });
  }
}

export async function savePersistedAppState(state: PersistedAppState): Promise<void> {
  if (readOutcome !== "read") {
    throw new Error(
      readOutcome === "unreadable"
        ? "Not saved: the existing state file could not be read and is left untouched"
        : "Not saved: the existing state has not been loaded yet",
    );
  }
  const store = await getStore();
  await store.set(STATE_KEY, state);
  await store.save();
}
