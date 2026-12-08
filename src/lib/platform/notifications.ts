/**
 * Native (system) notifications and the clicks on them. Windows shows them from
 * the backend so a click can be routed back to a conversation; Android posts its
 * own from Rust; other desktops use the notification plugin.
 */
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import { invokeCommand } from "./bridge";
import { listen } from "@tauri-apps/api/event";
import { IS_ANDROID, IS_WINDOWS } from "./platform";
import type { NotificationTarget } from "./types";

interface NotificationActivation {
  id: string;
  target: NotificationTarget;
}

let permissionResolved = false;
let permissionGranted = false;

const INCOMING_NOTIFICATION_ID = 1001;
const INCOMING_NOTIFICATION_GROUP = "landrop";

async function ensurePermission(): Promise<boolean> {
  if (permissionResolved) return permissionGranted;

  permissionGranted = await isPermissionGranted();
  if (!permissionGranted) {
    permissionGranted = (await requestPermission()) === "granted";
  }

  permissionResolved = true;
  return permissionGranted;
}

export async function sendNativeNotification(
  title: string,
  body: string,
  target: NotificationTarget,
): Promise<void> {
  // Android receive notifications are emitted from Rust so they still work
  // when the WebView is backgrounded or paused.
  if (IS_ANDROID) return;
  if (IS_WINDOWS) {
    await invokeCommand("show_native_notification", {
      notification: { title, body, target, silent: true },
    });
    return;
  }
  if (!(await ensurePermission())) return;
  await sendNotification({
    id: INCOMING_NOTIFICATION_ID,
    group: INCOMING_NOTIFICATION_GROUP,
    title,
    body,
  });
}

/** Subscribe before draining cold-start activations; event/queue races are deduplicated. */
export async function onNotificationActivation(
  callback: (target: NotificationTarget) => void,
): Promise<() => void> {
  if (!IS_WINDOWS) return () => {};
  const seen = new Set<string>();
  let disposed = false;
  function deliver(activation: NotificationActivation) {
    if (disposed || !activation?.id || seen.has(activation.id)) return;
    const target = activation.target;
    if (
      !target ||
      (target.kind !== "updates" && !(target.kind === "peer" && typeof target.peerId === "string"))
    )
      return;
    seen.add(activation.id);
    if (seen.size > 128) {
      // A Set iterates in insertion order: the first id is the oldest.
      const oldest = seen.values().next();
      if (!oldest.done) seen.delete(oldest.value);
    }
    callback(target);
  }
  let drainQueue = Promise.resolve();
  function drain() {
    const current = drainQueue.then(async () => {
      if (disposed) return;
      const pending = await invokeCommand<NotificationActivation[]>(
        "take_notification_activations",
      );
      pending.forEach(deliver);
    });
    // Keep later wakeups usable after a failed IPC call.
    drainQueue = current.catch(() => {});
    return current;
  }
  const unlisten = await listen<NotificationActivation>("native-notification-activated", () => {
    // Events only wake the queue reader. Delivering them immediately could let an
    // older startup-drain response override the user's newest click.
    void drain().catch(() => {});
  });
  try {
    await drain();
  } catch (error) {
    disposed = true;
    unlisten();
    throw error;
  }
  return () => {
    disposed = true;
    unlisten();
  };
}
