<!-- Compact desktop conversations use this same row for the chat and the window controls. -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import Badge from "$lib/ui/Badge.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import { IS_MOBILE } from "$lib/platform/platform";
  import {
    windowClose,
    windowMinimize,
    windowStartDrag,
    windowToggleMaximize,
  } from "$lib/platform/window";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { getUpdaterState } from "$lib/state/updater-state.svelte";
  import { shortcut } from "$lib/ui/commands";

  let { onback, children }: { onback?: () => void; children?: Snippet } = $props();
  const app = getAppState();
  const updater = getUpdaterState();
  const inSettings = $derived(app.activeView === "settings");
  const update = $derived(updater.needsAttention);

  function handleMouseDown(event: MouseEvent) {
    if (IS_MOBILE || event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button, input, a, [role='button'], [data-no-drag]"))
      return;
    if (event.detail === 2) void windowToggleMaximize();
    else void windowStartDrag();
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<header
  class="flex items-center shrink-0 px-1 min-h-(--md-spec-target-size)"
  class:gap-2={!children}
  class:border-b={!!children}
  class:border-outline-variant={!!children}
  onmousedown={handleMouseDown}
>
  {#if children}
    <div class="flex-1 min-w-0">{@render children()}</div>
  {:else if inSettings}
    <IconButton title="Back" onclick={onback}><Icon name="arrow_back" /></IconButton>
    <h1 class="type-title-medium-emphasized">Settings</h1>
  {:else}
    <img class="ms-3 rounded-extra-small" src="/app-icon.png" alt="" width="24" height="24" />
    <h1 class="type-title-medium-emphasized">LanDrop</h1>
    {#if app.devices.identity && app.conversations.length}
      <span class="truncate type-body-medium text-on-surface-variant">
        · {app.devices.identity.alias}
      </span>
    {/if}
  {/if}
  {#if !children}<span class="self-stretch flex-1 min-w-5"></span>{/if}
  {#if !children && !inSettings}
    <IconButton
      title={IS_MOBILE ? "Settings" : "Settings (" + shortcut("settings") + ")"}
      aria-label={update ? "Settings, update available" : "Settings"}
      onclick={() => (app.activeView = "settings")}
    >
      {#if update}<Badge><Icon name="settings" /></Badge>{:else}<Icon name="settings" />{/if}
    </IconButton>
  {/if}
  {#if !IS_MOBILE}
    <span class="h-6 mx-1 border-s border-outline-variant"></span>
    <div class="flex items-center">
      <IconButton title="Minimize" onclick={() => void windowMinimize()}>
        <Icon name="remove" size={20} />
      </IconButton>
      <IconButton title="Close to tray" onclick={() => void windowClose()}>
        <Icon name="close" size={20} />
      </IconButton>
    </div>
  {/if}
</header>
