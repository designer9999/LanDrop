import { check, type Update } from "@tauri-apps/plugin-updater";
import { invokeCommand } from "./bridge";
import { IS_ANDROID } from "./platform";

export type UpdateResource = Pick<Update, "version" | "body" | "download" | "install" | "close"> & {
  /** Android can require explicit approval to install updates from this source. */
  requestPermission?: () => Promise<boolean>;
};

interface AndroidRelease {
  version?: string;
  body?: string;
  needsPermission: boolean;
}

/** The native side owns the feed, download path, version and signature verification. */
export async function checkRelease(): Promise<UpdateResource | null> {
  if (!IS_ANDROID) return check({ timeout: 30_000 });
  const release = await invokeCommand<AndroidRelease>("plugin:file-helper|checkUpdate");
  if (!release.version) return null;
  return {
    version: release.version,
    body: release.body,
    requestPermission: release.needsPermission
      ? async () =>
          (await invokeCommand<{ allowed: boolean }>("plugin:file-helper|allowUpdates")).allowed
      : undefined,
    download: () => invokeCommand<void>("plugin:file-helper|downloadUpdate"),
    install: () => invokeCommand<void>("plugin:file-helper|installUpdate"),
    close: async () => {},
  };
}
