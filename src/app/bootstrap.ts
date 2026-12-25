/**
 * The startup sequence: read the saved state, subscribe to the backend, then
 * start discovery. The order matters — every listener is registered before the
 * LAN service starts, so the first peer events cannot be missed.
 *
 * Discovery that cannot start (its port is taken) is not a failed app: the
 * listeners stay, the reason is shown where the devices would be, and a
 * Refresh starts it again.
 */
import {
  onLanChatEvent,
  onLanFilesReceived,
  onLanLog,
  onLanPeerDiscovered,
  onLanPeerLost,
  onLanTextReceived,
  onTailscaleStatus,
  onTransferProgress,
} from "$lib/platform/events";
import { getFileInfo } from "$lib/platform/files";
import { getStatus, startLanService } from "$lib/platform/lan";
import { onNotificationActivation } from "$lib/platform/notifications";
import { getReceiveFolderSettings } from "$lib/platform/settings";
import type { NotificationTarget, UnlistenFn } from "$lib/platform/types";
import { applyMica } from "$lib/platform/window";
import type { LogEntry } from "$lib/state/model";
import { errorText } from "$lib/utils/errors";
import { describeDiscoveryFailure } from "../features/peers/discovery";
import { restoreSavedState } from "./restore";
import type { AppServices } from "./services";
import { repairStoredMessagePaths } from "./stored-paths";

export interface StartupHooks {
  /** Start the update schedule only once saved preferences are known. */
  onRestored?: () => UnlistenFn;
  /** Show a short message to the user. */
  notify: (message: string) => void;
  /** A native notification was clicked. */
  onNotificationTarget: (target: NotificationTarget) => void;
  /** Whether the translucent window backdrop is switched on. */
  micaEnabled: () => boolean;
}

/** Thrown inside the sequence when the app was torn down while a step was waiting. */
class Disposed extends Error {}

/** Start the app. Returns the function that stops listening to the backend. */
export function startApp(
  services: Pick<AppServices, "app" | "controller" | "autosave" | "history">,
  hooks: StartupHooks,
): () => void {
  const { app, controller, autosave, history } = services;
  const listeners: UnlistenFn[] = [];
  let disposed = false;
  let stopUpdates: UnlistenFn | undefined;

  function stopListening() {
    for (const unlisten of listeners.splice(0)) unlisten();
  }

  /** Keep the listeners of a step, or release them at once when the app is already gone. */
  function keep(...unlisten: UnlistenFn[]) {
    if (!disposed) {
      listeners.push(...unlisten);
      return;
    }
    for (const stop of unlisten) stop();
    throw new Disposed();
  }

  /** Every await is followed by this: nothing is applied to a torn-down app. */
  function alive() {
    if (disposed) throw new Disposed();
  }

  async function listenForNotificationClicks() {
    try {
      keep(await onNotificationActivation(hooks.onNotificationTarget));
    } catch (error) {
      if (error instanceof Disposed) throw error;
      app.logs.add("warn", `Notification activation unavailable: ${errorText(error)}`);
    }
  }

  async function readStatus() {
    const status = await getStatus();
    alive();
    app.devices.localIp = status.local_ip ?? "unknown";
    if (status.app_version) app.appVersion = status.app_version;
  }

  /**
   * The receive folders belong to Rust — the UI writes through
   * set_peer_out_folder / set_default_out_folder at the moment of action, and
   * the display copy follows each write. This reads them once at startup.
   */
  async function readReceiveFolders() {
    try {
      const saved = await getReceiveFolderSettings();
      alive();
      const { settings, devices } = app;
      settings.updateReceiveOption("outFolder", saved.default_out_folder?.trim() || undefined);
      settings.updateReceiveOption("sortByDate", saved.sort_by_date ?? false);
      devices.setPeerFolders(saved.peer_folders ?? {});
    } catch (error) {
      if (error instanceof Disposed) throw error;
      app.logs.add("warn", `Could not read the receive folder settings: ${errorText(error)}`);
    }
  }

  async function listenToBackend() {
    const results = await Promise.allSettled([
      onLanLog((level, text) => app.logs.add(logLevel(level), text)),
      onLanPeerDiscovered((peer) => {
        app.upsertDevice(peer);
        app.logs.add("success", `Device discovered: ${peer.alias} (${peer.ip})`);
      }),
      onLanPeerLost((peerId) => {
        app.devices.markOffline(peerId);
        app.logs.add("warn", `Device offline: ${app.devices.get(peerId)?.alias ?? peerId}`);
      }),
      onTailscaleStatus((status) => {
        app.devices.tailscaleStatus = status;
      }),
      onLanTextReceived((event) => controller.handleText(event)),
      onLanFilesReceived((event) => controller.handleFiles(event)),
      onLanChatEvent((event) => controller.handleChatEvent(event)),
      onTransferProgress((event) => controller.handleProgress(event)),
    ]);
    keep(...results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : [])));
    // Half a set of listeners is not a working app.
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  }

  /** Start mDNS discovery; when it cannot start, say why and keep everything else running. */
  async function startDiscovery() {
    try {
      await startLanService();
    } catch (error) {
      alive();
      app.logs.add("error", `Discovery could not start: ${errorText(error)}`);
      app.devices.discoveryError = describeDiscoveryFailure(error);
    }
  }

  async function repairStoredPaths() {
    try {
      const repaired = await repairStoredMessagePaths(app, async (path) =>
        Boolean(await getFileInfo(path)),
      );
      if (repaired > 0) {
        hooks.notify(
          `Re-linked ${repaired} saved item${repaired === 1 ? "" : "s"} to your current folder`,
        );
      }
    } catch (error) {
      app.logs.add("warn", `Could not repair stored message paths: ${errorText(error)}`);
    }
  }

  async function run() {
    await restoreSavedState({
      app,
      autosave,
      history,
      notify: hooks.notify,
      alive,
    });
    alive();
    app.restored = true;
    stopUpdates = hooks.onRestored?.();
    await listenForNotificationClicks();
    await readStatus();
    await readReceiveFolders();
    if (hooks.micaEnabled()) {
      applyMica(true).catch((error) =>
        app.logs.add("warn", `Transparency unavailable: ${errorText(error)}`),
      );
    }
    await listenToBackend();
    // Start mDNS discovery only after every frontend listener is ready.
    await startDiscovery();
    alive();
    await repairStoredPaths();
  }

  run().catch((error) => {
    if (disposed || error instanceof Disposed) return;
    stopListening();
    app.logs.add("error", `Application startup failed: ${errorText(error)}`);
    app.restored = true;
    // Shown where the devices would be; a snackbar would only say it again.
    app.devices.discoveryError = "LanDrop could not start. Check the debug log in Settings.";
  });

  return () => {
    disposed = true;
    stopUpdates?.();
    stopListening();
  };
}

function logLevel(level: string): LogEntry["level"] {
  return level === "success" || level === "error" || level === "warn" ? level : "info";
}
