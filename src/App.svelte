<!--
  The app's layout: title bar, the conversation list beside the open
  conversation (or in a drawer on narrow windows), the settings page, and the
  overlays that sit above everything. What the app does lives in src/app/.
-->
<script lang="ts">
  import { onMount, tick } from "svelte";
  import { getThemeState } from "$lib/theme/theme-store.svelte";
  import { applyThemeToDOM } from "$lib/theme/apply-theme";
  import type { NotificationTarget } from "$lib/platform/types";
  import { windowShow } from "$lib/platform/window";
  import type { DiscoveredDevice } from "$lib/state/model";
  import { getSnackbar, notify } from "$lib/state/snackbar.svelte";

  import Icon from "$lib/ui/Icon.svelte";
  import Snackbar from "$lib/ui/Snackbar.svelte";
  import ContextMenu from "$lib/ui/ContextMenu.svelte";
  import DeviceSettingsDialog from "./features/peers/DeviceSettingsDialog.svelte";
  import ConversationList from "./features/conversations/ConversationList.svelte";
  import Welcome from "./features/conversations/Welcome.svelte";
  import ChatView from "./features/chat/ChatView.svelte";
  import SettingsPage from "./features/settings/SettingsPage.svelte";
  import LegacyTransferBar from "./app/LegacyTransferBar.svelte";
  import NavDrawer from "./app/NavDrawer.svelte";
  import TitleBar from "./app/TitleBar.svelte";
  import { useAutosave } from "./app/autosave.svelte";
  import { startApp } from "./app/bootstrap";
  import { useQuickSendHotkey } from "./app/hotkeys.svelte";
  import { useReadTracking } from "./app/read-tracking.svelte";
  import { createServices } from "./app/services";
  import { startUpdatePolling } from "./app/update-poller";

  const theme = getThemeState();
  const snackbar = getSnackbar();
  const services = createServices();
  const { app, updater, controller, autosave } = services;

  // Adaptive layout: a conversation list pane beside the chat on wide windows,
  // a drawer on narrow ones.
  let windowWidth = $state(window.innerWidth);
  const expanded = $derived(windowWidth >= 760);
  let drawerOpen = $state(false);

  let settingsPage: SettingsPage | undefined = $state();
  let deviceDialogOpen = $state(false);
  let editingDevice = $state<DiscoveredDevice | null>(null);

  function openDeviceSettings(id: string) {
    editingDevice = app.devices.get(id) ?? null;
    deviceDialogOpen = editingDevice !== null;
  }

  /** A native notification was clicked: show what it was about. */
  function followNotification(target: NotificationTarget) {
    void windowShow();
    if (target.kind === "updates") {
      app.activeView = "settings";
      // The settings page mounts with the view change; ask it once it exists.
      void tick().then(() => settingsPage?.showUpdateDetails());
      void updater.check();
      return;
    }
    if (!app.openConversation(target.peerId)) {
      notify("This conversation is no longer in your saved history.");
    }
    drawerOpen = false;
  }

  $effect(() => {
    applyThemeToDOM(theme.tokens, theme.isDark);
  });
  useAutosave(autosave);
  useQuickSendHotkey(app, notify);
  useReadTracking(app);

  onMount(() =>
    startApp(services, {
      notify,
      onNotificationTarget: followNotification,
      micaEnabled: () => theme.mica,
    }),
  );
  onMount(() => startUpdatePolling(updater, app));
</script>

<svelte:window bind:innerWidth={windowWidth} />

<div
  class="app-shell"
  class:mica-on={theme.mica}
  class:expanded
  style:--mica-opacity={theme.mica ? 0.05 + (theme.micaOpacity * 0.75) / 100 : 1}
>
  <TitleBar
    {expanded}
    onopendrawer={() => (drawerOpen = true)}
    ondevicesettings={openDeviceSettings}
  />

  <main class="content-area">
    {#if app.activeView === "settings"}
      <div class="settings-scroll">
        <div class="settings-column">
          <SettingsPage bind:this={settingsPage} />
        </div>
      </div>
    {:else}
      {#if expanded}
        <aside class="list-pane">
          <ConversationList />
        </aside>
      {/if}
      <div class="chat-pane">
        {#if app.activeDevice}
          {#key app.activeDevice.id}
            <ChatView
              device={app.activeDevice}
              {controller}
              compact={!expanded}
              ondevicesettings={openDeviceSettings}
            />
          {/key}
        {:else if app.conversations.length > 0}
          <div class="pick">
            <Icon name={app.drafts.unassignedFileCount ? "outbox" : "forum"} size={36} />
            <p>
              {app.drafts.unassignedFileCount
                ? `${app.drafts.unassignedFileCount} file${app.drafts.unassignedFileCount === 1 ? " is" : "s are"} ready — choose who to send ${app.drafts.unassignedFileCount === 1 ? "it" : "them"} to.`
                : "Choose a device to start chatting."}
            </p>
            {#if !expanded}
              <button class="pick-button" onclick={() => (drawerOpen = true)}>Show devices</button>
            {/if}
          </div>
        {:else}
          <Welcome />
        {/if}
      </div>
    {/if}
  </main>

  {#if controller.transfers.legacy}
    <LegacyTransferBar transfer={controller.transfers.legacy} />
  {/if}
</div>

{#if drawerOpen && !expanded && app.activeView !== "settings"}
  <NavDrawer onclose={() => (drawerOpen = false)} />
{/if}

<!-- Mounted per opening, so each one starts from the device's saved settings. -->
{#if editingDevice}
  <DeviceSettingsDialog
    bind:open={deviceDialogOpen}
    device={editingDevice}
    onclose={() => {
      deviceDialogOpen = false;
      editingDevice = null;
    }}
  />
{/if}

<ContextMenu />
<Snackbar message={snackbar.message} seq={snackbar.seq} bind:visible={snackbar.visible} />

<style>
  .app-shell {
    display: flex;
    flex-direction: column;
    height: 100vh;
    background: var(--md-sys-color-surface);
    color: var(--md-sys-color-on-surface);
    overflow: hidden;
    user-select: none;
  }

  /* ── Panes ── */
  .list-pane {
    width: clamp(260px, 30vw, 340px);
    flex-shrink: 0;
    min-height: 0;
    background: var(--md-sys-color-surface-container-low);
    border-right: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 50%, transparent);
  }
  .chat-pane {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .pick {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    color: var(--md-sys-color-on-surface-variant);
    font-size: 14px;
  }
  .pick p {
    margin: 0;
  }
  .pick-button {
    margin-top: 8px;
    height: 40px;
    padding: 0 20px;
    border: none;
    border-radius: 20px;
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
    font: inherit;
    font-weight: 500;
    cursor: pointer;
  }

  /* ── Content ── */
  .content-area {
    flex: 1;
    display: flex;
    flex-direction: row;
    min-height: 0;
  }
  .settings-scroll {
    flex: 1;
    overflow-y: auto;
    padding: 16px;
    /* Hint compositor for smoother scrolling on WebKitGTK (Linux) */
    contain: layout paint;
  }

  .settings-column {
    max-width: 760px;
    margin: 0 auto;
  }

  /* ── Mica mode — transparent backgrounds ── */
  :global(body.mica-active) {
    background: transparent !important;
  }
  .app-shell.mica-on {
    background: rgba(0, 0, 0, var(--mica-opacity, 0.7));
  }
  .mica-on .list-pane {
    background: rgba(255, 255, 255, 0.04);
  }
  .mica-on .settings-scroll {
    background: transparent;
  }
  .mica-on :global(.bg-surface-container-low) {
    background: rgba(255, 255, 255, 0.06) !important;
    backdrop-filter: blur(4px);
  }
  .mica-on :global(.shadow-level1) {
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3) !important;
  }
</style>
