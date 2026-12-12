import type { DownloadEvent } from "@tauri-apps/plugin-updater";
import { checkRelease, type UpdateResource } from "$lib/platform/updates";
import { relaunch } from "@tauri-apps/plugin-process";
import { errorText } from "$lib/utils/errors";

type Guard = () => boolean;
type Rollback = () => Promise<void>;
type AvailableCallback = (version: string) => void | Promise<void>;
type UpdatePhase =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "downloaded"
  | "installing"
  | "ready"
  | "error";

/** What the rest of the app has to say before the updater may close it. */
export interface UpdaterHost {
  /** Why an update must wait right now (a transfer, an unsent draft); "" when it may go ahead. */
  blockedReason: () => string;
  /** Flush unsaved state. Discard any temporary backup if the installer aborts. */
  prepareToExit: () => Promise<void | Rollback>;
}

interface UpdaterDependencies extends UpdaterHost {
  check: () => Promise<UpdateResource | null>;
  relaunch: () => Promise<void>;
}

export class UpdaterState {
  phase = $state<UpdatePhase>("idle");
  version = $state("");
  releaseNotes = $state("");
  error = $state("");
  errorPhase = $state<"check" | "install" | "restart" | null>(null);
  downloadedBytes = $state(0);
  totalBytes = $state<number | null>(null);
  hasChecked = $state(false);
  permissionRequired = $state(false);

  private resource: UpdateResource | null = null;
  private checkInFlight: Promise<void> | null = null;
  private installInFlight: Promise<boolean> | null = null;
  private restartInFlight: Promise<boolean> | null = null;
  private disposed = false;
  private deps: Pick<UpdaterDependencies, "check" | "relaunch">;
  /** Reactive, so a button bound to blockedReason follows a host connected later. */
  private host = $state.raw<UpdaterHost>({
    // Until the app shell connects itself, nothing blocks and nothing needs saving.
    blockedReason: () => "",
    prepareToExit: async () => {},
  });

  constructor(dependencies: Partial<UpdaterDependencies> = {}) {
    this.deps = {
      check: dependencies.check ?? checkRelease,
      relaunch: dependencies.relaunch ?? relaunch,
    };
    this.connect({
      blockedReason: dependencies.blockedReason ?? this.host.blockedReason,
      prepareToExit: dependencies.prepareToExit ?? this.host.prepareToExit,
    });
  }

  /** Let the app say when an update must wait, and save its state before the exit. */
  connect(host: UpdaterHost) {
    this.host = host;
  }

  get busy(): boolean {
    return this.phase === "checking" || this.phase === "downloading" || this.phase === "installing";
  }

  get needsAttention(): boolean {
    return (
      this.phase === "available" ||
      this.phase === "downloaded" ||
      this.phase === "ready" ||
      this.errorPhase === "install"
    );
  }

  get blockedReason(): string {
    return this.host.blockedReason();
  }

  get progressPercent(): number | null {
    return this.totalBytes && this.totalBytes > 0
      ? Math.min(100, Math.round((this.downloadedBytes / this.totalBytes) * 100))
      : null;
  }

  /** Checking only retrieves release metadata; it never installs or restarts. */
  check(onAvailable?: AvailableCallback): Promise<void> {
    if (
      this.disposed ||
      this.installInFlight ||
      this.phase === "downloaded" ||
      this.phase === "ready"
    )
      return Promise.resolve();
    if (this.checkInFlight) return this.checkInFlight;
    this.checkInFlight = this.performCheck(onAvailable).finally(() => {
      this.checkInFlight = null;
    });
    return this.checkInFlight;
  }

  private async closeResource(resource: UpdateResource | null) {
    if (resource) await resource.close().catch(() => {});
  }

  private async performCheck(onAvailable?: AvailableCallback) {
    this.phase = "checking";
    this.error = "";
    this.errorPhase = null;
    const previous = this.resource;
    this.resource = null;
    await this.closeResource(previous);
    if (this.disposed) return;
    try {
      const update = await this.deps.check();
      if (this.disposed) {
        await this.closeResource(update);
        return;
      }
      this.resource = update;
      this.permissionRequired = !!update?.requestPermission;
      this.hasChecked = true;
      this.version = update?.version ?? "";
      this.releaseNotes = update?.body ?? "";
      this.phase = update ? "available" : "idle";
      if (update && onAvailable) {
        // Notification failures do not turn a successful release check into a failed one.
        void Promise.resolve()
          .then(() => onAvailable(update.version))
          .catch(() => {});
      }
    } catch (error) {
      if (this.disposed) return;
      this.phase = "error";
      this.errorPhase = "check";
      this.error = `Could not check for updates: ${errorText(error)}`;
    }
  }

  /** Automatic attempts recheck the preference and activity at every exit boundary. */
  install(allowAutomatic?: Guard): Promise<boolean> {
    if (this.installInFlight) return this.installInFlight;
    if (this.disposed || this.checkInFlight || this.phase === "ready")
      return Promise.resolve(false);
    if (this.blockedReason) {
      this.error = this.blockedReason;
      return Promise.resolve(false);
    }
    this.installInFlight = this.performInstall(allowAutomatic).finally(() => {
      this.installInFlight = null;
    });
    return this.installInFlight;
  }

  private async performInstall(allowAutomatic?: Guard): Promise<boolean> {
    this.error = "";
    this.errorPhase = null;
    let rollback: void | Rollback = undefined;
    try {
      if (!this.resource) await this.performCheck();
      const update = this.resource;
      if (!update || this.disposed) return false;
      if (this.permissionRequired && update.requestPermission) {
        // Opening Android settings is only ever the result of an explicit tap.
        if (allowAutomatic) return false;
        this.permissionRequired = !(await update.requestPermission());
        if (this.disposed || this.permissionRequired) return false;
      }
      if (this.blockedReason || (allowAutomatic && !allowAutomatic())) return false;
      if (this.phase !== "downloaded") {
        this.phase = "downloading";
        this.downloadedBytes = 0;
        this.totalBytes = null;
        await update.download(
          (event: DownloadEvent) => {
            if (this.disposed) return;
            if (event.event === "Started") {
              this.downloadedBytes = 0;
              this.totalBytes = event.data.contentLength ?? null;
            } else if (event.event === "Progress") {
              this.downloadedBytes += event.data.chunkLength;
            }
          },
          { timeout: 120_000 },
        );
      }
      if (this.disposed) return false;
      this.phase = "downloaded";
      if (this.blockedReason || (allowAutomatic && !allowAutomatic())) {
        if (!allowAutomatic) this.error = this.blockedReason;
        return false;
      }
      this.phase = "installing";
      rollback = await this.host.prepareToExit();
      if (this.disposed) return false;
      if (this.blockedReason || (allowAutomatic && !allowAutomatic())) {
        this.phase = "downloaded";
        if (!allowAutomatic) this.error = this.blockedReason;
        return false;
      }
      // Windows hands off to the signed installer, which reopens LanDrop.
      await update.install({ restartAfterInstall: true });
      rollback = undefined;
      if (this.disposed) return false;
      this.phase = "ready";
      this.resource = null;
      await this.closeResource(update);
      return true;
    } catch (error) {
      if (!this.disposed) {
        this.phase = "error";
        this.errorPhase = "install";
        this.error = `Could not install the update: ${errorText(error)}`;
      }
      const failed = this.resource;
      this.resource = null;
      await this.closeResource(failed);
      return false;
    } finally {
      if (rollback) {
        await rollback().catch(() => {
          this.error = "Couldn't clear the update backup. Reopen LanDrop before trying again.";
        });
      }
      if (this.disposed) {
        const abandoned = this.resource;
        this.resource = null;
        await this.closeResource(abandoned);
      }
    }
  }

  restart(allowAutomatic?: Guard): Promise<boolean> {
    if (this.restartInFlight) return this.restartInFlight;
    if (this.disposed || this.phase !== "ready") return Promise.resolve(false);
    if (this.blockedReason) {
      this.error = this.blockedReason;
      return Promise.resolve(false);
    }
    this.restartInFlight = this.performRestart(allowAutomatic).finally(() => {
      this.restartInFlight = null;
    });
    return this.restartInFlight;
  }

  private async performRestart(allowAutomatic?: Guard): Promise<boolean> {
    this.error = "";
    try {
      await this.host.prepareToExit();
      if (this.disposed) return false;
      if (this.blockedReason || (allowAutomatic && !allowAutomatic())) {
        if (!allowAutomatic) this.error = this.blockedReason;
        return false;
      }
      await this.deps.relaunch();
      return true;
    } catch (error) {
      this.errorPhase = "restart";
      this.error = `Could not restart LanDrop: ${errorText(error)}`;
      return false;
    }
  }

  async dispose() {
    this.disposed = true;
    // In-flight operations release their resources after their native calls settle.
    if (this.installInFlight) return;
    const resource = this.resource;
    this.resource = null;
    await this.closeResource(resource);
  }
}

let instance: UpdaterState | null = null;

export function getUpdaterState(): UpdaterState {
  if (!instance) instance = new UpdaterState();
  return instance;
}
