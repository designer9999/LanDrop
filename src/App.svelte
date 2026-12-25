<script lang="ts">
  import { onMount, tick } from "svelte";
  import { windowSizeClass } from "$lib/design/tokens";
  import { getThemeState } from "$lib/theme/theme-store.svelte";
  import { applyThemeToDOM, applyTransparencyToDOM } from "$lib/theme/apply-theme";
  import type { NotificationTarget } from "$lib/platform/types";
  import { onAndroidBack, onDragDrop, windowShow } from "$lib/platform/window";
  import type { DiscoveredDevice } from "$lib/state/model";
  import { getSnackbar, notify } from "$lib/state/snackbar.svelte";

  import { getDeviceIdentity } from "$lib/platform/settings";
  import { blocked, matches } from "$lib/ui/commands";
  import { describePickedFile } from "$lib/platform/files";
  import { menu } from "$lib/ui/menu-state.svelte";
  import DropOverlay from "./features/transfer/DropOverlay.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import LoadingIndicator from "$lib/ui/LoadingIndicator.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import ProgressIndicator from "$lib/ui/ProgressIndicator.svelte";
  import { IS_ANDROID, IS_MOBILE } from "$lib/platform/platform";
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
  const installingAndroid = $derived(IS_ANDROID && updater.phase === "installing");

  let windowWidth = $state(window.innerWidth);
  /** Wide enough for the conversation list to have its own pane. */
  const twoPane = $derived(windowWidth >= windowSizeClass.expanded);
  const inSettings = $derived(app.activeView === "settings");
  /** First run: nothing to show but the welcome card, which also says how discovery is doing. */
  const welcome = $derived(app.restored && !app.activeDevice && app.conversations.length === 0);
  let drawerOpen = $state(false);
  let searchDrawer = $state(false);
  let deviceList: ConversationList | undefined = $state();
  let chat: ChatView | undefined = $state();
  const showList = $derived(!welcome && (twoPane || !app.activeDevice));

  function showDevices(search = false) {
    if (showList) deviceList?.focusSearch();
    else if (!welcome) {
      searchDrawer = search;
      drawerOpen = true;
    }
  }

  function back() {
    if (inSettings) {
      if (!settingsPage?.back()) app.activeView = "transfer";
    } else if (!chat?.back() && (!twoPane || IS_ANDROID) && app.activeDevice) {
      app.showDeviceList();
    }
  }

  // The same Escape path dismisses the topmost menu, dialog or editing mode first.
  const handlesBack = $derived(IS_ANDROID && (inSettings || !!app.activeDevice || !!menu.current));
  $effect(() => {
    if (handlesBack)
      return onAndroidBack(() => {
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      });
  });

  let dragOver = $state(false);
  const canDrop = () => !inSettings && !document.querySelector("[data-modal-layer]");

  async function drop(paths: string[]) {
    dragOver = false;
    if (!canDrop()) return;
    if (chat) {
      if (chat.allowDrop()) await chat.addPaths(paths);
      else notify("Finish the current action before attaching files");
      return;
    }
    // The user will choose a recipient. Discovery must never choose one for them.
    app.showDeviceList();
    const files = await Promise.all(paths.map(describePickedFile));
    paths.forEach((path, i) => app.drafts.addFile(null, path, files[i]));
  }

  onMount(() => {
    if (IS_MOBILE) return;
    const listener = onDragDrop(
      (paths) =>
        void app.drafts
          .prepareAttachments(() => drop(paths))
          .catch(() => notify("Couldn't attach these files")),
      () => (dragOver = canDrop()),
      () => (dragOver = false),
    ).catch(() => null);
    return () => void listener.then((off) => off?.());
  });

  function handleKeydown(event: KeyboardEvent) {
    if (installingAndroid) return;
    if (blocked(event)) return;
    if (matches(event, "settings")) app.activeView = "settings";
    else if (!inSettings && matches(event, "devices")) showDevices(true);
    else if (matches(event, "search")) {
      if (inSettings) settingsPage?.focusSearch();
      else if (chat) chat.search();
      else deviceList?.focusSearch();
    } else if (chat && matches(event, "files")) chat.attachFiles();
    else if (event.key === "Escape") back();
    else return;
    event.preventDefault();
  }

  onMount(() => {
    void getDeviceIdentity()
      .then((identity) => (app.devices.identity = identity))
      .catch(() => app.logs.add("warn", "Could not load this device’s identity"));
  });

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
      if (updater.phase === "idle") void updater.check();
      return;
    }
    if (!app.openConversation(target.peerId, false)) {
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
      onNotificationTarget: followNotification,
      // A development server must never install a production release over a developer build.
      onRestored: import.meta.env.PROD ? () => startUpdatePolling(updater, app) : undefined,
      micaEnabled: () => theme.mica,
    }),
  );
</script>

<svelte:window bind:innerWidth={windowWidth} onkeydown={handleKeydown} />

<div
  class="shell"
  inert={installingAndroid && !inSettings}
  class:shell-two-pane={twoPane && !inSettings && !welcome}
  class:shell-list={showList}
  class:shell-settings={inSettings}
>
  {#if twoPane || !app.activeDevice || inSettings}
    <TitleBar onback={back} />
  {/if}
  {#if waitingFiles && !inSettings}
    <div
      class="flex gap-2 px-4 py-1 items-center bg-secondary-container text-on-secondary-container"
    >
      <p role="status" class="flex-1 type-body-medium">
        Choose a device for {waitingFiles}
        {waitingFiles === 1 ? "file" : "files"}. Review before sending.
      </p>
      {#if app.activeDevice && !twoPane}
        <IconButton inherit title="Choose a device" onclick={() => showDevices()}>
          <Icon name="devices" />
        </IconButton>
      {/if}
      <IconButton
        inherit
        title="Remove pending attachments"
        onclick={() => app.drafts.clearUnassigned()}
      >
        <Icon name="close" />
      </IconButton>
    </div>
  {/if}
  <main class="content">
    {#if inSettings}
      <SettingsPage bind:this={settingsPage} expanded={twoPane} />
    {:else if !app.restored}
      <!-- Usually gone before the first frame. Showing the welcome card here,
           or an empty list, would greet every start as if it were the first. -->
      <div class="grid flex-1 place-items-center">
        <span class="late"><LoadingIndicator aria-label="Loading your conversations" /></span>
      </div>
    {:else if welcome}
      <Welcome
        ondevice={() => {
          app.activeView = "settings";
          void tick().then(() => settingsPage?.show("device"));
        }}
      />
    {:else}
      {#if showList}
        <aside
          class="w-full min-h-0 shrink-0 expanded:w-(--md-spec-layout-fixed-pane-width) large:w-(--md-spec-layout-fixed-pane-width-large)"
        >
          <ConversationList bind:this={deviceList} transfers={controller.transfers} />
        </aside>
      {/if}
      {#if twoPane || app.activeDevice}
        <div class="detail-pane">
          {#if app.activeDevice}
            {#key app.activeDevice.id}
              <ChatView
                bind:this={chat}
                device={app.activeDevice}
                {controller}
                ondevicesettings={openDeviceSettings}
                onback={twoPane
                  ? undefined
                  : IS_MOBILE
                    ? () => app.showDeviceList()
                    : () => showDevices()}
              />
            {/key}
          {:else}
            <EmptyState
              icon={waitingFiles ? "outbox" : "devices"}
              title={waitingFiles ? "Choose a recipient" : "Choose a device"}
            >
              <p>
                {waitingFiles
                  ? "Review your attachments before sending."
                  : "Open a conversation to share files and messages or read saved history."}
              </p>
            </EmptyState>
          {/if}
        </div>
      {/if}
    {/if}
  </main>

  {#if dragOver && !inSettings}<DropOverlay peerAlias={app.activeDevice?.alias} />{/if}
  {#if controller.transfers.legacy}
    <LegacyTransferBar transfer={controller.transfers.legacy} />
  {/if}
</div>

{#if installingAndroid && !inSettings}
  <div
    class="fixed inset-x-0 top-0 bg-surface-container-high p-4 text-on-surface type-body-medium"
    role="status"
  >
    <p class="mb-2">Installing LanDrop {updater.version}…</p>
    <ProgressIndicator aria-label="Installing the update" />
  </div>
{/if}

<NavDrawer bind:open={drawerOpen} transfers={controller.transfers} search={searchDrawer} />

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
  bind:visible={snackbar.visible}
  actionLabel={snackbar.undo ? "Undo" : undefined}
  onaction={snackbar.undo}
  closable={!!snackbar.undo}
  ondismiss={() => (snackbar.undo = undefined)}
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
  .shell-list,
  .shell-settings {
    --_canvas: var(--md-sys-color-surface-container);
  }
  .content {
    flex: 1;
    display: flex;
    min-block-size: 0;
  }

  /* Only a wait long enough to wonder about gets an indicator. */
  .late {
    animation: app-enter-fade var(--app-motion-spring-fast-effects)
      var(--md-sys-motion-duration-long1) both;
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
