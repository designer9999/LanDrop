import { sendNativeNotification } from "$lib/platform/notifications";
import { IS_ANDROID, IS_MOBILE } from "$lib/platform/platform";
import type { AppState } from "$lib/state/app-state.svelte";
import { notify } from "$lib/state/snackbar.svelte";
import type { UpdaterState } from "$lib/state/updater-state.svelte";
import { errorText } from "$lib/utils/errors";

const DAY = 24 * 60 * 60 * 1000;
const QUIET_PERIOD = 15_000;

/** Check once at launch and once per day. A deferred install never polls the network. */
export function startUpdatePolling(
  updater: UpdaterState,
  app: AppState,
  announce: typeof sendNativeNotification = sendNativeNotification,
): () => void {
  if (IS_MOBILE && !IS_ANDROID) return () => {};
  let stopped = false;
  let nextCheck = 0;
  let retriedOnReconnect = false;
  let idleAfter = 0;
  let daily: ReturnType<typeof setTimeout>;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const announced = new Set<string>();

  function activity() {
    idleAfter = Date.now() + QUIET_PERIOD;
  }

  function canInstall() {
    return (
      !stopped &&
      app.settings.autoUpdate &&
      Date.now() >= idleAfter &&
      !globalThis.document?.querySelector("[data-modal-layer]") &&
      (!IS_ANDROID || !globalThis.document?.hidden)
    );
  }

  async function offerUpdate() {
    const version = updater.version;
    if (stopped || !app.settings.notificationsEnabled || announced.has(version)) return;
    announced.add(version);
    const title = `LanDrop ${version} is available`;
    if (IS_ANDROID) {
      notify(`${title}. Open Settings → About to update.`);
      return;
    }
    try {
      await announce(title, "View the update and choose when to install it.", { kind: "updates" });
    } catch (error) {
      announced.delete(version);
      app.logs.add("warn", `Update notification unavailable: ${errorText(error)}`);
    }
  }

  async function applyWhenSafe() {
    if (stopped || !updater.needsAttention || updater.errorPhase) return;
    if (!app.settings.autoUpdate || updater.permissionRequired) {
      await offerUpdate();
      return;
    }
    if (!updater.blockedReason && canInstall()) {
      if (updater.phase !== "ready") await updater.install(canInstall);
      if (updater.phase === "ready" && canInstall() && !IS_ANDROID) {
        if (await updater.restart(canInstall)) return;
      }
    }
    if (stopped || updater.errorPhase || !updater.needsAttention) return;
    if (IS_ANDROID && updater.phase === "ready") return;
    // A draft or transfer may have appeared during the download or final save.
    retry = setTimeout(() => void applyWhenSafe(), QUIET_PERIOD);
  }

  function checkNow() {
    if (stopped) return;
    // On resume, skip missed days and rebase the timer. Focus and visibility
    // events can arrive together with a delayed timer.
    nextCheck = Date.now() + DAY;
    retriedOnReconnect = false;
    clearTimeout(daily);
    clearTimeout(retry);
    daily = setTimeout(checkNow, DAY);
    void updater.check().then(applyWhenSafe);
  }

  function onWake() {
    if (Date.now() >= nextCheck) checkNow();
  }

  // Cold starts can race the network coming online. Recover a failed check
  // once, keeping the original deadline even on an unstable connection.
  function onReconnect() {
    if (stopped || retriedOnReconnect || updater.errorPhase !== "check") return;
    retriedOnReconnect = true;
    void updater.check().then(applyWhenSafe);
  }

  const win = globalThis.window;
  const doc = globalThis.document;
  const inputs = ["pointerdown", "keydown", "wheel", "input"];
  for (const input of inputs)
    win?.addEventListener(input, activity, { capture: true, passive: true });
  win?.addEventListener("focus", onWake);
  win?.addEventListener("online", onReconnect);
  doc?.addEventListener("visibilitychange", onWake);
  checkNow();

  return () => {
    stopped = true;
    clearTimeout(daily);
    clearTimeout(retry);
    for (const input of inputs) win?.removeEventListener(input, activity, true);
    win?.removeEventListener("focus", onWake);
    win?.removeEventListener("online", onReconnect);
    doc?.removeEventListener("visibilitychange", onWake);
    void updater.dispose();
  };
}
