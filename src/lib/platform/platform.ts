/** What this build runs on: read once, because none of it changes while the page lives. */
import { invokeCommand } from "./bridge";
import type { PlatformInfo } from "./types";

const userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent;

/** A phone or tablet webview: no window chrome, no global shortcuts, no file manager. */
export const IS_MOBILE = /Android|iPhone|iPad|iPod/i.test(userAgent);
export const IS_ANDROID = /Android/i.test(userAgent);
export const IS_WINDOWS = /Windows/i.test(userAgent);
export const IS_MACOS = !IS_MOBILE && /Macintosh|Mac OS X/i.test(userAgent);

/** This platform, by the name the microphone help uses. */
export const PLATFORM_NAME: "android" | "windows" | "macos" | "linux" = IS_ANDROID
  ? "android"
  : IS_WINDOWS
    ? "windows"
    : IS_MACOS
      ? "macos"
      : "linux";

export async function getPlatformInfo(): Promise<PlatformInfo> {
  return invokeCommand<PlatformInfo>("get_platform_info");
}
