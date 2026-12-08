<!--
  The app's layout. A compact or medium window shows one pane: the title bar
  carries the device strip, the conversation fills the window and the
  conversation list opens as a drawer. From the expanded window class up the
  list is a pane of its own beside the conversation (Foundations/Layout,
  list-detail: one pane below 840dp, two from there). Settings replace both.
  What the app does lives in src/app/.
-->
<script lang="ts">
  import { onMount, tick } from "svelte";
  import { windowSizeClass } from "$lib/design/tokens";
  import { getThemeState } from "$lib/theme/theme-store.svelte";
  import { applyThemeToDOM, applyTransparencyToDOM } from "$lib/theme/apply-theme";
  import type { NotificationTarget } from "$lib/platform/types";
  import { windowShow } from "$lib/platform/window";
  import type { DiscoveredDevice } from "$lib/state/model";
  import { getSnackbar, notify } from "$lib/state/snackbar.svelte";

  import Button from "$lib/ui/Button.svelte";
  import Snackbar from "$lib/ui/Snackbar.svelte";
  import ContextMenu from "$lib/ui/ContextMenu.svelte";
  import EmptyState from "./features/common/EmptyState.svelte";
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
  import { useVoiceGuard } from "./app/voice-guard.svelte";
  import { createServices } from "./app/services";
  import { startUpdatePolling } from "./app/update-poller";

  const theme = getThemeState();
  const snackbar = getSnackbar();
  const services = createServices();
  const { app, updater, controller, autosave, history } = services;

  let windowWidth = $state(window.innerWidth);
  /** Wide enough for the conversation list to have its own pane. */
  const twoPane = $derived(windowWidth >= windowSizeClass.expanded);
  const inSettings = $derived(app.activeView === "settings");
  /** First run: nothing to show but the welcome card, which also says how discovery is doing. */
  const welcome = $derived(!app.activeDevice && app.conversations.length === 0);
  let drawerOpen = $state(false);

  // The drawer belongs to the one-pane conversation layout.
  $effect(() => {
    if (twoPane || inSettings) drawerOpen = false;
  });

  let settingsPage: SettingsPage | undefined = $state();
  let deviceDialogOpen = $state(false);
  let editingDevice = $state<DiscoveredDevice | null>(null);

  const waitingFiles = $derived(app.drafts.unassignedFileCount);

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
  // While the window is translucent, the backdrop follows the opacity slider
  // as it moves (turning translucency on and off is applyMica's job).
  $effect(() => {
    if (theme.mica) applyTransparencyToDOM(true, theme.micaOpacity);
  });
  useAutosave(autosave, history);
  useQuickSendHotkey(app, notify);
  useReadTracking(app);
  useVoiceGuard(app, controller.voice);

  onMount(() =>
    startApp(services, {
      notify,
      reload: () => location.reload(),
      onNotificationTarget: followNotification,
      micaEnabled: () => theme.mica,
    }),
  );
  onMount(() => startUpdatePolling(updater, app));
</script>

<svelte:window bind:innerWidth={windowWidth} />

{#snippet showDevices()}
  <Button variant="tonal" onclick={() => (drawerOpen = true)}>Show devices</Button>
{/snippet}

<div class="shell" class:shell-two-pane={twoPane && !inSettings} class:shell-settings={inSettings}>
  <TitleBar
    expanded={twoPane}
    onopendrawer={() => (drawerOpen = true)}
    ondevicesettings={openDeviceSettings}
  />

  <main class="content">
    {#if inSettings}
      <SettingsPage bind:this={settingsPage} />
    {:else}
      {#if twoPane}
        <aside
          class="list-pane w-(--md-spec-layout-fixed-pane-width) large:w-(--md-spec-layout-fixed-pane-width-large)"
        >
          <ConversationList quiet={welcome} />
        </aside>
      {/if}
      <div class="detail-pane">
        {#if app.activeDevice}
          {#key app.activeDevice.id}
            <ChatView
              device={app.activeDevice}
              {controller}
              ondevicesettings={openDeviceSettings}
            />
          {/key}
        {:else if app.conversations.length > 0}
          <EmptyState
            actions={twoPane ? undefined : showDevices}
            icon={waitingFiles ? "outbox" : "forum"}
            title={waitingFiles
              ? `${waitingFiles} file${waitingFiles === 1 ? "" : "s"} ready to send`
              : "No conversation open"}
          >
            <p>
              {waitingFiles
                ? `Choose the device to send ${waitingFiles === 1 ? "it" : "them"} to.`
                : twoPane
                  ? "Choose a device from the list to read its conversation or send it something."
                  : "Open the device list to read a conversation or send something."}
            </p>
          </EmptyState>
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

<NavDrawer bind:open={drawerOpen} />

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
<Snackbar
  message={snackbar.message}
  seq={snackbar.seq}
  actionLabel={snackbar.action?.label}
  onaction={() => snackbar.action?.run()}
  closable={snackbar.action !== null}
  bind:visible={snackbar.visible}
/>

<style>
  .shell {
    /* The window: a single conversation is the surface itself. */
    --_canvas: var(--md-sys-color-surface);
    display: flex;
    flex-direction: column;
    block-size: 100vh;
    background-color: var(--_canvas);
    color: var(--md-sys-color-on-surface);
    overflow: hidden;
    user-select: none;
  }
  /* Lists and panes are surfaces of their own on a canvas one step darker. */
  .shell-two-pane,
  .shell-settings {
    --_canvas: var(--md-sys-color-surface-container);
  }
  .content {
    flex: 1;
    display: flex;
    min-block-size: 0;
  }

  /* Two panes: the list keeps Material's fixed pane width (360dp, and 412dp
     from the large window class up; set in the markup, where the breakpoint
     is), the conversation takes the rest as a surface of its own. */
  .list-pane {
    flex-shrink: 0;
    min-block-size: 0;
  }
  .detail-pane {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-inline-size: 0;
    min-block-size: 0;
    background-color: var(--md-sys-color-surface);
  }
  .shell-two-pane .detail-pane {
    margin-block-end: var(--md-spec-layout-margin-compact);
    margin-inline-end: var(--md-spec-layout-margin-compact);
    border-radius: var(--md-sys-shape-corner-extra-large);
    overflow: hidden;
  }

  /* A translucent window: the canvas lets the backdrop through at the opacity
     chosen in Settings; panes and bubbles stay solid, so text keeps its
     contrast. */
  :global(:root[data-transparent]) .shell {
    background-color: color-mix(
      in srgb,
      var(--_canvas) calc(var(--app-backdrop-opacity, 1) * 100%),
      transparent
    );
  }
  :global(:root[data-transparent]) .detail-pane {
    background-color: color-mix(
      in srgb,
      var(--md-sys-color-surface) calc(var(--app-backdrop-opacity, 1) * 100%),
      transparent
    );
  }
  :global(:root[data-transparent]) .shell:not(.shell-two-pane) .detail-pane {
    background-color: transparent;
  }
</style>
