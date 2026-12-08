<!--
  The custom title bar: where you are (the app's name, the device strip, or
  Settings with a way back), the way into Settings, and on desktop the window
  controls. Dragging it moves the window; a double click maximizes it.
-->
<script lang="ts">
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

  function handleTitlebarMouseDown(e: MouseEvent) {
    // There is no window to drag or maximize on a phone.
    if (IS_MOBILE || e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("button, input, a, [role='button'], .peer-chip, .no-drag")) return;
    if (e.detail === 2) {
      void windowToggleMaximize();
    } else {
      void windowStartDrag();
    }
  }
</script>

<!-- Custom title bar -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="titlebar" onmousedown={handleTitlebarMouseDown}>
  <div class="titlebar-content">
    {#if app.activeView === "settings"}
      <IconButton title="Back" onclick={() => (app.activeView = "transfer")}>
        <Icon name="arrow_back" size={20} />
      </IconButton>
      <span class="titlebar-title">Settings</span>
    {:else if expanded}
      <img class="titlebar-logo" src="/app-icon.png" alt="" width="22" height="22" />
      <span class="titlebar-title">LanDrop</span>
    {:else}
      <span class="drawer-button">
        <IconButton title="Conversations" onclick={onopendrawer}>
          <Icon name="menu" size={20} />
        </IconButton>
        {#if app.totalUnread > 0}<span class="drawer-badge">{app.totalUnread}</span>{/if}
      </span>
      <div class="peer-strip">
        <PeerBar onedit={ondevicesettings} />
      </div>
    {/if}
    <span class="flex-1"></span>
    {#if app.activeView !== "settings"}
      <IconButton title="Settings" onclick={() => (app.activeView = "settings")}>
        <Icon name="settings" size={20} />
      </IconButton>
    {/if}
  </div>

  {#if !IS_MOBILE}
    <div class="titlebar-controls">
      <IconButton title="Minimize" onclick={() => void windowMinimize()}>
        <Icon name="remove" size={20} />
      </IconButton>
      <IconButton title="Close" onclick={() => void windowClose()}>
        <Icon name="close" size={20} />
      </IconButton>
    </div>
  {/if}
</div>

<style>
  .titlebar {
    --icon-button-size: 40px;
    display: flex;
    align-items: stretch;
    background: var(--md-sys-color-surface);
    border-bottom: 1px solid
      color-mix(in srgb, var(--md-sys-color-outline-variant) 50%, transparent);
    flex-shrink: 0;
  }
  .titlebar-content {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 8px 4px 8px 8px;
    flex: 1;
    min-width: 0;
    min-height: 48px;
  }
  .titlebar-controls {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: 2px;
    padding-right: 4px;
  }
  .peer-strip {
    flex: 1;
    min-width: 0;
    overflow: hidden;
  }
  .titlebar-title {
    font-size: 15px;
    font-weight: 600;
    font-variation-settings: "wdth" 112;
    padding-left: 4px;
  }
  .titlebar-logo {
    margin-left: 8px;
    border-radius: 6px;
  }
  .drawer-button {
    position: relative;
    display: inline-flex;
  }
  .drawer-badge {
    position: absolute;
    top: 0;
    right: 0;
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    border-radius: 8px;
    font-size: 10px;
    font-weight: 700;
    line-height: 16px;
    text-align: center;
    background: var(--md-sys-color-error);
    color: var(--md-sys-color-on-error);
    pointer-events: none;
  }

  /* Mica: the app shell (App.svelte) turns transparent; so does the bar. */
  :global(.mica-on) .titlebar {
    background: transparent;
  }
</style>
