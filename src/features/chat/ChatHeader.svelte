<script lang="ts">
  import { tick } from "svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import SearchField from "$lib/ui/SearchField.svelte";
  import { shortcut } from "$lib/ui/commands";
  import PeerAvatar from "../peers/PeerAvatar.svelte";
  import PeerBar from "../peers/PeerBar.svelte";
  import Badge from "$lib/ui/Badge.svelte";
  import { getUpdaterState } from "$lib/state/updater-state.svelte";
  import { getAppState } from "$lib/state/app-state.svelte";
  import type { DiscoveredDevice } from "$lib/state/model";
  import { menu, MENU_DIVIDER, type MenuEntry } from "$lib/ui/menu-state.svelte";
  import { tooltip } from "$lib/ui/tooltip-state.svelte";
  import { peerRouteDescription } from "$lib/utils/peer-utils";
  import { IS_MOBILE } from "$lib/platform/platform";
  import { openReceiveFolder } from "$lib/platform/files";
  import { notify } from "$lib/state/snackbar.svelte";

  interface Props {
    device: DiscoveredDevice;
    resultCount: number;
    onback?: () => void;
    onsettings: () => void;
    onclear: () => void;
    ondelete: () => void;
  }

  let { device, resultCount, onback, onsettings, onclear, ondelete }: Props = $props();
  const app = getAppState();
  let searching = $state(!!app.messageSearch);
  let field: SearchField | undefined = $state();
  let bar: HTMLElement;
  let width = $state(0);
  const route = $derived(peerRouteDescription(device));
  const status = $derived(device.online && device.network ? "Online · " + route : route);
  const compact = $derived(!IS_MOBILE && !!onback);
  const tuckStars = $derived(compact && width < 340 && !app.starredOnly);
  const updater = getUpdaterState();
  const update = $derived(compact && updater.needsAttention);

  export function search() {
    searching = true;
    void tick().then(() => field?.focus());
  }

  export function closeSearch() {
    if (!searching) return false;
    searching = false;
    app.messageSearch = "";
    void tick().then(() => bar?.querySelector<HTMLElement>("[data-start-search]")?.focus());
    return true;
  }

  function openMore(anchor: HTMLElement) {
    const entries: MenuEntry[] = [
      { kind: "item", label: "Device settings", icon: "tune", onselect: onsettings },
    ];
    if (tuckStars) {
      entries.unshift({
        kind: "item",
        label: "Starred messages",
        icon: "star",
        onselect: () => (app.starredOnly = true),
      });
    }
    if (IS_MOBILE || compact) {
      entries.push({
        kind: "item",
        label: "Settings",
        hint: update ? "Update available" : compact ? shortcut("settings") : undefined,
        icon: "settings",
        onselect: () => (app.activeView = "settings"),
      });
    }
    if (!IS_MOBILE) {
      entries.push({
        kind: "item",
        label: "Open receive folder",
        icon: "folder_open",
        onselect: () =>
          void openReceiveFolder(device.outFolder || app.settings.receiveOptions.outFolder).catch(
            () => notify("Couldn't open the receive folder. Check Receiving in Settings."),
          ),
      });
    }
    menu.openAt(anchor, [
      ...entries,
      MENU_DIVIDER,
      { kind: "item", label: "Clear chat", icon: "mop", onselect: onclear },
      {
        kind: "item",
        label: "Delete conversation",
        icon: "delete_forever",
        danger: true,
        onselect: ondelete,
      },
    ]);
  }
</script>

{#snippet star()}
  <IconButton
    title={app.starredOnly ? "Show all messages" : "Starred messages"}
    aria-label="Starred messages"
    selected={app.starredOnly}
    onclick={() => (app.starredOnly = !app.starredOnly)}
  >
    <Icon name="star" />
  </IconButton>
{/snippet}

<header
  class={compact ? "compact flex items-center" : "app-bar border-b border-outline-variant"}
  bind:this={bar}
  bind:clientWidth={width}
>
  {#if searching}
    <div class="min-w-0 flex-1 enter-fade">
      <SearchField
        bind:this={field}
        bind:value={app.messageSearch}
        label={app.starredOnly ? "Search starred" : "Search chat"}
        count={resultCount}
        onclose={closeSearch}
        trailing={star}
      />
    </div>
  {:else}
    {#if onback}
      {#if compact}
        <IconButton
          title={"Devices (" + shortcut("devices") + ")"}
          aria-label={app.totalUnread
            ? "Conversations, " + app.totalUnread + " unread"
            : "Conversations"}
          onclick={onback}
        >
          {#if app.totalUnread}<Badge value={app.totalUnread}><Icon name="menu" /></Badge>
          {:else}<Icon name="menu" />{/if}
        </IconButton>
      {:else}
        <IconButton title="Back to devices" onclick={onback}>
          <Icon name="arrow_back" />
        </IconButton>
      {/if}
    {/if}
    <button
      type="button"
      class="identity state-layer flex gap-3 items-center rounded-full min-w-0 text-start cursor-pointer py-1 px-2 min-h-(--md-spec-target-size)"
      aria-label="Device settings for {device.alias}, {status}"
      onclick={onsettings}
      {@attach tooltip(() =>
        compact ? `${device.alias} · ${status} · Device settings` : "Device settings",
      )}
    >
      <span class="avatar">
        <PeerAvatar
          name={device.alias}
          color={device.color}
          icon={device.avatarIcon}
          online={device.online}
          size={compact ? "bar" : "list"}
        />
      </span>
      <span class="flex min-w-0 flex-col">
        <span
          class={compact
            ? "type-title-small-emphasized truncate"
            : "type-title-medium-emphasized truncate"}
        >
          {device.alias}
        </span>
        <span class="flex items-center gap-1 text-on-surface-variant type-body-small">
          {#if app.starredOnly}
            <Icon name="star" size={16} filled />
            <span class="truncate" role="status">
              {resultCount}<span class:sr-only={compact}> starred</span>
            </span>
          {:else}
            <span class="truncate">{status}</span>
          {/if}
        </span>
      </span>
    </button>
    {#if compact}
      <div class="flex-1 min-w-0"><PeerBar /></div>
      <span class="w-6 shrink-0 self-stretch"></span>
    {:else}
      <span class="flex-1"></span>
    {/if}
    <IconButton
      data-start-search
      title={IS_MOBILE ? "Search" : "Search (" + shortcut("search") + ")"}
      aria-label="Search"
      onclick={search}
    >
      <Icon name="search" />
    </IconButton>
    {#if !tuckStars}{@render star()}{/if}
    <IconButton
      title="Conversation options"
      aria-haspopup="menu"
      onclick={(event) => openMore(event.currentTarget)}
    >
      {#if update}<Badge><Icon name="more_vert" /></Badge>{:else}<Icon name="more_vert" />{/if}
    </IconButton>
  {/if}
</header>

<style>
  header {
    container-type: inline-size;
  }
  .compact .identity {
    gap: var(--md-sys-measurement-space100);
    max-width: 50%;
  }
  /* Keep the recipient and route readable beside four touch targets. */
  @container (width < 40ch) {
    header:not(.compact) .avatar {
      display: none;
    }
  }
</style>
