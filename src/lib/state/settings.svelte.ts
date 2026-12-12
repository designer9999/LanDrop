/** Preferences kept in the saved state, and the display copy of the receive options Rust owns. */
import { DEFAULT_HOTKEYS } from "./model";
import type { HotkeySettings, PersistedAppState, ReceiveOptions } from "./model";

export class SettingsState {
  autoUpdate = $state(true);
  notificationsEnabled = $state(true);
  popOnReceive = $state(false);
  /**
   * Display copy of the default receive folder and date sorting. Rust owns
   * them (receive_folders.json); this follows what was last read or set.
   */
  receiveOptions = $state.raw<ReceiveOptions>({});
  hotkeys = $state.raw<HotkeySettings>({ ...DEFAULT_HOTKEYS });
  /** Why the quick-send shortcut is not registered right now ("" when it is, or is off). */
  hotkeyError = $state("");

  setNotifications(enabled: boolean) {
    this.notificationsEnabled = enabled;
  }

  setPopOnReceive(enabled: boolean) {
    this.popOnReceive = enabled;
  }

  updateReceiveOption<K extends keyof ReceiveOptions>(key: K, value: ReceiveOptions[K]) {
    this.receiveOptions = { ...this.receiveOptions, [key]: value };
  }

  updateHotkeys(updates: Partial<HotkeySettings>) {
    this.hotkeys = { ...this.hotkeys, ...updates };
  }

  /** Take the preferences of a saved snapshot. Receive options are not in it: Rust owns them. */
  restore(
    saved: Partial<
      Pick<PersistedAppState, "autoUpdate" | "notificationsEnabled" | "popOnReceive" | "hotkeys">
    >,
  ) {
    this.autoUpdate = saved.autoUpdate !== false;
    this.notificationsEnabled = saved.notificationsEnabled ?? true;
    this.popOnReceive = saved.popOnReceive ?? false;
    this.receiveOptions = {};
    this.hotkeys = { ...DEFAULT_HOTKEYS, ...(saved.hotkeys ?? {}) };
  }
}
