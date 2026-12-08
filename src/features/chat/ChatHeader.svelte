<!--
  The conversation's app bar (Components/App-Bars.txt, the small app bar):
  who you are talking to and how they are reachable, then search, the starred
  filter and the conversation's menu. Search opens in place as the search app
  bar: a full-width field in the bar, closed by its back button or Escape.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import PeerAvatar from "../peers/PeerAvatar.svelte";
  import { getAppState } from "$lib/state/app-state.svelte";
  import type { DiscoveredDevice } from "$lib/state/model";
  import { menu, MENU_DIVIDER } from "$lib/ui/menu-state.svelte";
  import { tooltip } from "$lib/ui/tooltip-state.svelte";
  import { peerRouteDescription } from "$lib/utils/peer-utils";

  interface Props {
    device: DiscoveredDevice;
    /** How many messages the search or the starred filter found; null while neither is on. */
    resultCount?: number | null;
    onsettings: () => void;
    onopenfolder: () => void;
    onclear: () => void;
    ondelete: () => void;
  }

  let { device, resultCount = null, onsettings, onopenfolder, onclear, ondelete }: Props = $props();

  const app = getAppState();
  // The header is created anew for every conversation, with search closed
  // (setActiveDevice clears the query). Coming back from Settings keeps the
  // query, so the field is shown again and the filter stays visible.
  let searching = $state(app.messageSearch !== "");
  let searchField: HTMLInputElement | undefined = $state();

  const routeIcon = $derived(
    !device.online ? "cloud_off" : device.network === "tailscale" ? "vpn_lock" : "lan",
  );
  const status = $derived(device.online ? `Online · ${peerRouteDescription(device)}` : "Offline");
  /** While the starred filter is on, the status line says so, with the count. */
  const starredLine = $derived(
    app.starredOnly && resultCount !== null
      ? resultCount === 1
        ? "Showing 1 starred message"
        : `Showing ${resultCount} starred messages`
      : "",
  );
  const results = $derived(
    resultCount === null || !app.messageSearch.trim()
      ? ""
      : resultCount === 1
        ? "1 message"
        : `${resultCount} messages`,
  );

  function openSearch() {
    searching = true;
    queueMicrotask(() => searchField?.focus());
  }

  function closeSearch() {
    searching = false;
    app.messageSearch = "";
  }

  function openMore(anchor: HTMLElement) {
    menu.openAt(anchor, [
      { kind: "item", label: "Device settings", icon: "tune", onselect: onsettings },
      { kind: "item", label: "Open receive folder", icon: "folder_open", onselect: onopenfolder },
      MENU_DIVIDER,
      { kind: "item", label: "Clear chat (keep starred)", icon: "mop", onselect: onclear },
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

<svelte:window
  onkeydown={(event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
      // Always ours: the webview's own find bar must not open.
      event.preventDefault();
      // A dialog, viewer, drawer or menu is on top: leave focus with it.
      if (document.querySelector("[data-modal-layer]")) return;
      openSearch();
    }
  }}
/>

<header class="bar">
  {#if searching}
    <div class="search enter-fade">
      <IconButton title="Close search" onclick={closeSearch}>
        <Icon name="arrow_back" />
      </IconButton>
      <input
        bind:this={searchField}
        bind:value={app.messageSearch}
        class="search-input type-body-large"
        type="search"
        placeholder="Search this conversation"
        aria-label="Search this conversation"
        autocomplete="off"
        spellcheck="false"
        onkeydown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            closeSearch();
          }
        }}
      />
      {#if results}
        <span class="search-count type-label-medium" role="status">{results}</span>
      {/if}
      {#if app.messageSearch}
        <IconButton
          title="Clear"
          aria-label="Clear search text"
          onclick={() => {
            app.messageSearch = "";
            searchField?.focus();
          }}
        >
          <Icon name="close" />
        </IconButton>
      {/if}
    </div>
  {:else}
    <button
      type="button"
      class="identity state-layer"
      aria-label="Device settings for {device.alias}, {status}"
      onclick={onsettings}
      {@attach tooltip("Device settings")}
    >
      <PeerAvatar
        name={device.alias}
        color={device.color}
        icon={device.avatarIcon}
        size="bar"
        online={device.online}
      />
      <span class="identity-text">
        <span class="identity-name type-title-large">{device.alias}</span>
        {#if starredLine}
          <span class="identity-status type-label-medium" role="status">
            <Icon name="star" size={16} filled />
            <span>{starredLine}</span>
          </span>
        {:else}
          <span class="identity-status type-label-medium" class:identity-online={device.online}>
            <Icon name={routeIcon} size={16} />
            <span>{status}</span>
          </span>
        {/if}
      </span>
    </button>
    <span class="space"></span>
    <IconButton title="Search (Ctrl+F)" aria-label="Search" onclick={openSearch}>
      <Icon name="search" />
    </IconButton>
    <IconButton
      title={app.starredOnly ? "Show all messages" : "Starred messages"}
      aria-label="Starred messages"
      selected={app.starredOnly}
      onclick={() => (app.starredOnly = !app.starredOnly)}
    >
      <Icon name="star" />
    </IconButton>
    <IconButton
      title="More"
      aria-label="Conversation options"
      aria-haspopup="menu"
      onclick={(event) => openMore(event.currentTarget)}
    >
      <Icon name="more_vert" />
    </IconButton>
  {/if}
</header>

<style>
  .bar {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: var(--md-comp-app-bar-icon-button-space);
    box-sizing: border-box;
    block-size: var(--md-comp-app-bar-small-container-height);
    padding-inline: var(--md-comp-app-bar-leading-space) var(--md-comp-app-bar-trailing-space);
    color: var(--md-sys-color-on-surface);
  }

  /* Who: one button, the way into the device's settings. */
  .identity {
    --state-layer-color: var(--md-sys-color-on-surface);
    display: flex;
    align-items: center;
    gap: var(--md-sys-measurement-space150);
    min-inline-size: 0;
    min-block-size: var(--md-spec-target-size);
    margin-inline-start: var(--md-sys-measurement-space50);
    padding: var(--md-sys-measurement-space50) var(--md-sys-measurement-space200)
      var(--md-sys-measurement-space50) var(--md-sys-measurement-space100);
    border: 0;
    border-radius: var(--md-sys-shape-corner-full);
    background-color: transparent;
    color: inherit;
    text-align: start;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .identity-text {
    display: flex;
    flex-direction: column;
    min-inline-size: 0;
  }
  .identity-name,
  .identity-status span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .identity-status {
    display: flex;
    align-items: center;
    gap: var(--md-sys-measurement-space50);
    min-inline-size: 0;
    color: var(--md-sys-color-on-surface-variant);
  }
  .identity-online :global(.material-symbols-rounded) {
    color: var(--app-color-success);
  }
  .space {
    flex: 1;
  }

  /* The search app bar: md.comp.app-bar.search.* and .small.search.* */
  .search {
    flex: 1;
    display: flex;
    align-items: center;
    gap: var(--md-sys-measurement-space50);
    box-sizing: border-box;
    min-inline-size: 0;
    block-size: var(--md-comp-app-bar-small-search-container-height);
    margin-inline: var(--md-comp-app-bar-search-leading-space);
    padding-inline: var(--md-sys-measurement-space50);
    border-radius: var(--md-comp-app-bar-small-search-container-shape);
    background-color: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-on-surface-variant);
  }
  /* The field has no outline of its own; the bar it fills carries the focus indicator. */
  .search:has(.search-input:focus-visible) {
    outline: var(--md-sys-state-focus-indicator-thickness) solid var(--md-sys-color-secondary);
    outline-offset: var(--md-sys-state-focus-indicator-inner-offset);
  }
  .search-input {
    flex: 1;
    min-inline-size: 0;
    border: 0;
    outline: none;
    background-color: transparent;
    color: var(--md-sys-color-on-surface);
    caret-color: var(--md-sys-color-primary);
    user-select: text;
  }
  .search-input::placeholder {
    color: var(--md-sys-color-on-surface-variant);
  }
  .search-input::-webkit-search-cancel-button {
    display: none;
  }
  .search-count {
    flex-shrink: 0;
    padding-inline: var(--md-sys-measurement-space100);
    white-space: nowrap;
  }
</style>
