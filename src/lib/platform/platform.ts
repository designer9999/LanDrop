/** What this build runs on: read once, because none of it changes while the page lives. */
import { invoke } from "@tauri-apps/api/core";
import type { PlatformInfo } from "./types";

const userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent;

/** A phone or tablet webview: no window chrome, no global shortcuts, no file manager. */
export const IS_MOBILE = /Android|iPhone|iPad|iPod/i.test(userAgent);
export const IS_ANDROID = /Android/i.test(userAgent);
export const IS_WINDOWS = /Windows/i.test(userAgent);

export async function getPlatformInfo(): Promise<PlatformInfo> {
  return invoke<PlatformInfo>("get_platform_info");
}
