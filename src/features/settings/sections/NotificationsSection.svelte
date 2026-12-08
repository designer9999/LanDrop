<!--
  How the app gets your attention when something arrives.
-->
<script lang="ts">
  import Switch from "$lib/ui/Switch.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { playReceiveSound } from "$lib/utils/notification-sound";

  const { settings } = getAppState();
</script>

<SettingsSection icon="notifications" title="Notifications">
  <div class="flex items-center justify-between py-1 mt-3">
    <div>
      <div class="text-sm text-on-surface">Notification sounds</div>
      <div class="text-xs text-on-surface-variant">Play sound when files or messages arrive</div>
    </div>
    <Switch
      checked={settings.notificationsEnabled}
      onchange={(v) => {
        settings.setNotifications(v);
        if (v) playReceiveSound();
      }}
    />
  </div>
  <div class="flex items-center justify-between py-1 mt-1">
    <div>
      <div class="text-sm text-on-surface">Pop up on receive</div>
      <div class="text-xs text-on-surface-variant">
        Bring window to front when messages or files arrive
      </div>
    </div>
    <Switch checked={settings.popOnReceive} onchange={(v) => settings.setPopOnReceive(v)} />
  </div>
  <div class="text-xs text-on-surface-variant mt-2 opacity-60">
    Closing the window minimizes to system tray. Right-click the tray icon for options.
  </div>
</SettingsSection>
