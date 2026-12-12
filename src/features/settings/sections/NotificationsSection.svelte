<script lang="ts">
  import Preference from "../Preference.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { IS_MOBILE } from "$lib/platform/platform";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { playReceiveSound } from "$lib/utils/notification-sound";
  const { settings } = getAppState();
</script>

<SettingsSection>
  <Preference
    icon="notifications"
    label={IS_MOBILE ? "In-app sound" : "Notify me"}
    description={IS_MOBILE
      ? "Play a sound when a message or file arrives"
      : "Play a sound and show an alert when a message or file arrives"}
    checked={settings.notificationsEnabled}
    onchange={(enabled) => {
      settings.setNotifications(enabled);
      if (enabled) playReceiveSound();
    }}
  />
  {#if !IS_MOBILE}
    <Preference
      icon="open_in_new"
      label="Pop up on receive"
      description="Bring LanDrop to the front when something arrives"
      checked={settings.popOnReceive}
      onchange={(enabled) => settings.setPopOnReceive(enabled)}
    />
  {/if}
  {#snippet note()}
    {IS_MOBILE
      ? "Manage system alerts in Android settings under Apps → LanDrop → Notifications."
      : "Closing the window keeps LanDrop running in the system tray. Right-click the tray icon to quit."}
  {/snippet}
</SettingsSection>
