/**
 * Discovery's health as the user sees it: why it is off, in words that say
 * how to get it back, and the one rescan every Refresh and Try again button
 * runs. The backend restarts discovery on a rescan, so the same call also
 * retries a start that failed.
 */
import { refreshLanDiscovery } from "$lib/platform/lan";
import type { AppState } from "$lib/state/app-state.svelte";
import { errorText } from "$lib/utils/errors";

/** "Address in use" as Windows (10048), Linux (98) and macOS (48) word it. */
const IN_USE = /in use|only one usage|EADDRINUSE|os error (?:10048|98|48)\b/i;
const PORT = /port (\d+)/i;

/** Why discovery is off, and what to do about it, from the error that stopped it. */
export function describeDiscoveryFailure(error: unknown): string {
  const text = errorText(error);
  const port = PORT.exec(text)?.[1];
  if (port && IN_USE.test(text)) {
    return `Port ${port} is in use by another app, perhaps another copy of LanDrop. Close it, then try again.`;
  }
  return `Discovery is off: ${text.replace(/\.$/, "")}. Try again, or check the debug log in Settings.`;
}

/** Restart discovery. True when it runs; otherwise the reason is in `discoveryError`. */
export async function rescanDevices(app: AppState): Promise<boolean> {
  if (app.devices.scanning) return false;
  app.devices.scanning = true;
  try {
    await refreshLanDiscovery();
    app.devices.discoveryError = "";
    return true;
  } catch (error) {
    app.logs.add("error", `Discovery could not start: ${errorText(error)}`);
    app.devices.discoveryError = describeDiscoveryFailure(error);
    return false;
  } finally {
    app.devices.scanning = false;
  }
}
