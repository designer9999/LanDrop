/**
 * Quiet update checks on desktop: once shortly after startup, then every six
 * hours. A new version is announced by one native notification; installing is
 * always the user's decision.
 */
import { sendNativeNotification } from "$lib/platform/notifications";
import { IS_MOBILE } from "$lib/platform/platform";
import type { AppState } from "$lib/state/app-state.svelte";
import type { UpdaterState } from "$lib/state/updater-state.svelte";
import { errorText } from "$lib/utils/errors";

const FIRST_CHECK_AFTER_MS = 30_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

/** Start polling. Returns the function that stops it and releases the updater. */
export function startUpdatePolling(
  updater: UpdaterState,
  app: AppState,
  announce: typeof sendNativeNotification = sendNativeNotification,
): () => void {
  // Android updates by downloading the APK from the release page.
  if (IS_MOBILE) return () => {};
  let stopped = false;
  /** Versions already announced in this session. */
  const announced = new Set<string>();

  async function checkQuietly() {
    if (stopped) return;
    await updater.check(async (version) => {
      if (stopped || !app.settings.notificationsEnabled || announced.has(version)) return;
      announced.add(version);
      try {
        await announce(
          `LanDrop ${version} is available`,
          "View the update and choose when to install it.",
          { kind: "updates" },
        );
      } catch (error) {
        announced.delete(version);
        app.logs.add("warn", `Update notification unavailable: ${errorText(error)}`);
      }
    });
  }

  const first = setTimeout(() => void checkQuietly(), FIRST_CHECK_AFTER_MS);
  const periodic = setInterval(() => void checkQuietly(), CHECK_EVERY_MS);
  return () => {
    stopped = true;
    clearTimeout(first);
    clearInterval(periodic);
    void updater.dispose();
  };
}
