<!-- One catalogue drives both panes, keyboard navigation and search. -->
<script lang="ts">
  import { tick } from "svelte";
  import { IS_MOBILE } from "$lib/platform/platform";
  import { getAppState } from "$lib/state/app-state.svelte";
  import SearchField from "$lib/ui/SearchField.svelte";
  import ListItem from "$lib/ui/ListItem.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import EmptyState from "../common/EmptyState.svelte";
  import AboutSection from "./sections/AboutSection.svelte";
  import DebugLogSection from "./sections/DebugLogSection.svelte";
  import DeviceSection from "./sections/DeviceSection.svelte";
  import HotkeysSection from "./sections/HotkeysSection.svelte";
  import NotificationsSection from "./sections/NotificationsSection.svelte";
  import ReceiveSection from "./sections/ReceiveSection.svelte";
  import TailscaleSection from "./sections/TailscaleSection.svelte";
  import ThemeSection from "./sections/ThemeSection.svelte";

  let { expanded }: { expanded: boolean } = $props();
  const app = getAppState();
  const sections = [
    {
      id: "device",
      title: "This device",
      icon: IS_MOBILE ? "smartphone" : "computer",
      summary: "Name, address and device ID",
      keys: "rename alias ip lan identity copy",
      component: DeviceSection,
    },
    {
      id: "receive",
      title: "Receiving",
      icon: "folder_open",
      summary: IS_MOBILE ? "Save files and organise by date" : "Save folder and date sorting",
      keys: "downloads files storage directory path transfer save automatic trust privacy encryption",
      component: ReceiveSection,
    },
    {
      id: "notifications",
      title: "Notifications",
      icon: "notifications",
      summary: IS_MOBILE ? "In-app sound" : "Sound, alerts and pop-ups",
      keys: "receive message pop up chime tray minimize",
      component: NotificationsSection,
    },
    {
      id: "appearance",
      title: "Appearance",
      icon: "palette",
      summary: "Theme, colour and palette",
      keys:
        "light dark color seed hex style variant reset " +
        (IS_MOBILE ? "" : "window mica transparency translucent opacity"),
      component: ThemeSection,
    },
    {
      id: "network",
      title: "Tailscale",
      icon: "lan",
      summary: IS_MOBILE ? "Network and discovery" : "Connection and discovery",
      keys: "lan wifi network firewall allow windows vpn tailnet",
      component: TailscaleSection,
    },
    {
      id: "shortcuts",
      title: "Keyboard shortcuts",
      icon: "keyboard",
      summary: "Quick send and in-app keys",
      keys: "hotkey global key binding f3 reset",
      component: HotkeysSection,
    },
    {
      id: "about",
      title: "About",
      icon: "info",
      summary: "Version, updates and help",
      keys: "automatic auto-update daily check release download apk restart install how it works",
      component: AboutSection,
    },
    {
      id: "log",
      title: "Troubleshooting",
      icon: "bug_report",
      summary: "Debug log",
      keys: "events errors diagnostics session clear copy",
      component: DebugLogSection,
    },
  ].filter((item) => !IS_MOBILE || item.id !== "shortcuts");

  let query = $state("");
  let chosen = $state<string | null>(null);
  let searchField: SearchField | undefined = $state();
  let panel: HTMLElement | undefined = $state();
  let nav: HTMLElement | undefined = $state();
  const matches = $derived(
    sections.filter(({ title, summary, keys }) => {
      const terms = [title, summary, keys].join(" ").toLowerCase();
      return query
        .toLowerCase()
        .trim()
        .split(/\s+/)
        .every((term) => terms.includes(term));
    }),
  );
  const current = $derived(
    matches.find((item) => item.id === chosen) ?? (expanded ? matches[0] : null),
  );

  export function focusSearch() {
    if (!expanded) chosen = null;
    void tick().then(() => searchField?.focus());
  }

  export function back() {
    if (chosen && !expanded) {
      const previous = chosen;
      chosen = null;
      void tick().then(() =>
        nav?.querySelectorAll("button")[matches.findIndex((item) => item.id === previous)]?.focus(),
      );
    } else if (query) {
      query = "";
      focusSearch();
    } else return false;
    return true;
  }

  export function showUpdateDetails() {
    show("about");
  }
  export function show(id?: string) {
    if (!id) return;
    if (!matches.some((item) => item.id === id)) query = "";
    chosen = id;
    void tick().then(() => panel?.querySelector<HTMLElement>("h2")?.focus());
  }
</script>

<div data-settings class="flex flex-1 min-h-0 min-w-0 gap-4 px-4 pb-4 justify-center">
  {#if expanded || !current}
    <div
      class="flex flex-col gap-4 w-full max-w-(--app-content-max-width) expanded:w-(--md-spec-layout-fixed-pane-width) min-w-0 pt-2 expanded:shrink-0"
    >
      <SearchField
        bind:this={searchField}
        bind:value={query}
        label="Search settings"
        count={matches.length}
        onsubmit={() => show(matches[0]?.id)}
      />
      <nav class="overflow-y-auto" aria-label="Settings categories" bind:this={nav}>
        {#if matches.length}
          <div class="segmented-list">
            {#each matches as item (item.id)}
              <ListItem
                selected={current?.id === item.id}
                onclick={() => show(item.id)}
                supportingText={item.id === "device"
                  ? (app.devices.identity?.alias ?? item.summary)
                  : item.summary}
              >
                {#snippet leading()}<Icon name={item.icon} />{/snippet}
                {item.title}
                {#snippet trailing()}<Icon name="chevron_right" size={20} />{/snippet}
              </ListItem>
            {/each}
          </div>
        {:else if !expanded}
          {@render empty()}
        {/if}
      </nav>
    </div>
  {/if}
  {#if current}
    {#key current.id}
      <div
        class="min-w-0 flex-1 max-w-(--app-content-max-width) overflow-y-auto enter-fade expanded:bg-surface-container-low expanded:rounded-extra-large expanded:p-5"
        bind:this={panel}
        role="region"
        aria-labelledby="settings-heading"
        id={"settings-" + current.id}
      >
        <h2 id="settings-heading" tabindex="-1" class="type-title-large-emphasized px-2 pt-2 pb-4">
          {current.title}
        </h2>
        <current.component />
      </div>
    {/key}
  {:else if expanded}
    <div class="flex flex-1 max-w-(--app-content-max-width)">{@render empty()}</div>
  {/if}
</div>

{#snippet empty()}
  <EmptyState title="No settings found" icon="search_off">
    <p>Try “name”, “files” or “theme”.</p>
  </EmptyState>
{/snippet}

<style>
  [data-settings] {
    --search-surface: var(--md-sys-color-surface-container-highest);
  }
  h2:focus {
    outline: none;
  }
</style>
