import { load } from "@tauri-apps/plugin-store";
import type { PersistedAppState } from "$lib/state/model";
import { errorText } from "$lib/utils/errors";

const STATE_KEY = "app-state";

let storePromise: ReturnType<typeof load> | null = null;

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

/** A file that was read but is not a store: damaged, empty or edited by hand. */
function isUnparseable(error: unknown): boolean {
  return /^Failed to deserialize store\./.test(errorText(error));
}

/**
 * Read the saved state. Resolves with null on a first run, and when the file
 * cannot be parsed: the next save replaces it with the current state. Rejects
 * when the file exists but cannot be read right now (locked, not permitted);
 * the caller then saves nothing this session, so good settings are not lost.
 */
export async function loadPersistedAppState(): Promise<PersistedAppState | null> {
  let store: Awaited<ReturnType<typeof load>> | null = null;
  try {
    store = await getStore();
    const state = await store.get<PersistedAppState>(STATE_KEY);
    if (state) return state;
    // Nothing stored — or the store plugin failed to read the file: it swallows
    // read and parse errors when it opens a store and hands back an empty one,
    // which looks exactly like a first run. Reloading reports the real error.
    try {
      await store.reload();
    } catch (error) {
      if (!isMissingFile(error) && !isUnparseable(error)) throw error;
    }
    return (await store.get<PersistedAppState>(STATE_KEY)) ?? null;
  } catch (error) {
    // The plugin writes every open store back to disk when the app exits, so
    // the empty store must be released or it would replace the file anyway.
    await store?.close().catch(() => {});
    throw new Error(errorText(error), { cause: error });
  }
}

export async function savePersistedAppState(state: PersistedAppState): Promise<void> {
  const store = await getStore();
  await store.set(STATE_KEY, state);
  await store.save();
}
