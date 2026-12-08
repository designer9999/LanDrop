<!--
  The custom title bar: where you are (the app's name, the device strip, or
  Settings with a way back), the way into Settings, and on desktop the window
  controls. Dragging it moves the window; a double click maximizes it.

  It is the window's app bar, so it takes the app bar's side spacing
  (Components/App-Bars.txt); its height is one 48dp target, not the 64dp of a
  small app bar, because the conversation's own app bar sits right under it.
-->
<script lang="ts">
  import Badge from "$lib/ui/Badge.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import PeerBar from "../features/peers/PeerBar.svelte";
  import { IS_MOBILE } from "$lib/platform/platform";
  import {
    windowClose,
    windowMinimize,
    windowStartDrag,
    windowToggleMaximize,
  } from "$lib/platform/window";
  import { getAppState } from "$lib/state/app-state.svelte";

  interface Props {
    /** Wide window: the conversation list has its own pane, so the bar shows the app's name. */
    expanded: boolean;
    onopendrawer: () => void;
    ondevicesettings: (id: string) => void;
  }

  let { expanded, onopendrawer, ondevicesettings }: Props = $props();

  const app = getAppState();
  const unread = $derived(app.totalUnread);

  function handleMouseDown(event: MouseEvent) {
    // There is no window to drag or maximize on a phone.
    if (IS_MOBILE || event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest("button, input, a, [role='button'], [data-no-drag]")) return;
    if (event.detail === 2) {
      void windowToggleMaximize();
    } else {
      void windowStartDrag();
    }
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<header class="titlebar" onmousedown={handleMouseDown}>
  <div class="titlebar-main">
    {#if app.activeView === "settings"}
      <IconButton title="Back" onclick={() => (app.activeView = "transfer")}>
        <Icon name="arrow_back" />
      </IconButton>
      <h1 class="titlebar-title type-title-medium">Settings</h1>
    {:else if expanded}
      <img class="titlebar-logo" src="/app-icon.png" alt="" width="24" height="24" />
      <h1 class="titlebar-title type-title-medium">LanDrop</h1>
    {:else}
      <IconButton
        title="Conversations"
        aria-label={unread > 0 ? `Conversations, ${unread} unread` : "Conversations"}
        onclick={onopendrawer}
      >
        {#if unread > 0}
          <Badge value={unread}><Icon name="menu" /></Badge>
        {:else}
          <Icon name="menu" />
        {/if}
      </IconButton>
      <div class="titlebar-strip">
        <PeerBar onedit={ondevicesettings} />
      </div>
    {/if}
    <span class="titlebar-space"></span>
    {#if app.activeView !== "settings"}
      <IconButton title="Settings" onclick={() => (app.activeView = "settings")}>
        <Icon name="settings" />
      </IconButton>
    {/if}
  </div>

  {#if !IS_MOBILE}
    <div class="titlebar-controls">
      <IconButton title="Minimize" onclick={() => void windowMinimize()}>
        <Icon name="remove" />
      </IconButton>
      <IconButton title="Close to tray" aria-label="Close" onclick={() => void windowClose()}>
        <Icon name="close" />
      </IconButton>
    </div>
  {/if}
</header>

<style>
  .titlebar {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: var(--md-comp-app-bar-icon-button-space);
    min-block-size: var(--md-spec-target-size);
    padding-inline: var(--md-comp-app-bar-leading-space) var(--md-comp-app-bar-trailing-space);
    color: var(--md-sys-color-on-surface);
  }
  .titlebar-main {
    flex: 1;
    display: flex;
    align-items: center;
    gap: var(--md-comp-app-bar-icon-button-space);
    min-inline-size: 0;
  }
  .titlebar-controls {
    display: flex;
    align-items: center;
    flex-shrink: 0;
  }
  .titlebar-strip {
    flex: 0 1 auto;
    min-inline-size: 0;
  }
  .titlebar-space {
    flex: 1;
    align-self: stretch;
  }
  .titlebar-title {
    margin: 0;
    padding-inline: var(--md-sys-measurement-space100);
    white-space: nowrap;
  }
  .titlebar-logo {
    margin-inline-start: var(--md-sys-measurement-space150);
    border-radius: var(--md-sys-shape-corner-extra-small);
  }
</style>
