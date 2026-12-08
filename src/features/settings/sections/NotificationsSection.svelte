<!--
  How the app gets your attention when something arrives.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import ListItem from "$lib/ui/ListItem.svelte";
  import Switch from "$lib/ui/Switch.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { IS_MOBILE } from "$lib/platform/platform";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { playReceiveSound } from "$lib/utils/notification-sound";

  const { settings } = getAppState();
</script>

<SettingsSection title="Notifications">
  <ListItem supportingText="A sound and a notification when a message or file arrives">
    {#snippet leading()}<Icon name="notifications" />{/snippet}
    Notify me
    {#snippet trailing()}
      <Switch
        aria-label="Notify me when a message or file arrives"
        checked={settings.notificationsEnabled}
        onchange={(enabled) => {
          settings.setNotifications(enabled);
          if (enabled) playReceiveSound();
        }}
      />
    {/snippet}
  </ListItem>
  <ListItem supportingText="Bring the window to the front when something arrives">
    {#snippet leading()}<Icon name="open_in_new" />{/snippet}
    Pop up on receive
    {#snippet trailing()}
      <Switch
        aria-label="Bring the window to the front when something arrives"
        checked={settings.popOnReceive}
        onchange={(enabled) => settings.setPopOnReceive(enabled)}
      />
    {/snippet}
  </ListItem>
  {#snippet note()}
    {#if !IS_MOBILE}
      <p>
        Closing the window keeps LanDrop running in the system tray, so messages still arrive.
        Right-click the tray icon to quit.
      </p>
    {/if}
  {/snippet}
</SettingsSection>
