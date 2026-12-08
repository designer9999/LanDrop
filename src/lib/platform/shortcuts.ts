/** The app's one global shortcut (desktop only — the plugin is imported lazily so mobile never loads it). */
import { IS_MOBILE } from "./platform";

async function registerShortcut(shortcut: string, cb: () => void): Promise<void> {
  const { register, unregister, isRegistered } = await import("@tauri-apps/plugin-global-shortcut");
  // A reloaded page finds its old registration still held by the backend.
  const already = await isRegistered(shortcut);
  if (already) await unregister(shortcut);
  await register(shortcut, (event) => {
    if (event.state === "Pressed") cb();
  });
}

async function unregisterShortcut(shortcut: string): Promise<void> {
  const { unregister, isRegistered } = await import("@tauri-apps/plugin-global-shortcut");
  const already = await isRegistered(shortcut);
  if (already) await unregister(shortcut);
}

let activeShortcut: string | null = null;
let shortcutChanges: Promise<void> = Promise.resolve();

/**
 * Make `shortcut` the app's one global shortcut, or release it with null.
 * Changes apply strictly in the order they were asked for, and the previous
 * shortcut is released before the next one is taken. Rejects when the system
 * refuses the new shortcut (unparseable, or taken by another app); nothing is
 * registered then. `cb` is bound when the shortcut is registered.
 */
export function setGlobalShortcut(shortcut: string | null, cb: () => void): Promise<void> {
  const change = shortcutChanges.then(async () => {
    if (IS_MOBILE || shortcut === activeShortcut) return;
    if (activeShortcut) {
      const previous = activeShortcut;
      activeShortcut = null;
      // Best effort: a registration that survives this is replaced the next
      // time the same shortcut is set (registerShortcut releases it first).
      await unregisterShortcut(previous).catch(() => {});
    }
    if (!shortcut) return;
    await registerShortcut(shortcut, cb);
    activeShortcut = shortcut;
  });
  // A refused shortcut must not block the changes queued after it.
  shortcutChanges = change.catch(() => {});
  return change;
}
