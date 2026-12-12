<!-- The active device has its own labelled button. Use spare title-bar space
  for other online peers, leaving the device drawer available at every width. -->
<script lang="ts">
  import { getAppState } from "$lib/state/app-state.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import { specValues } from "$lib/design/tokens";
  import { smoothScroll } from "$lib/ui/motion";
  import PeerChip from "./PeerChip.svelte";

  const app = getAppState();
  const devices = $derived(app.devices.online.filter((device) => device.id !== app.activeDeviceId));
  const unread = $derived(new Map(app.conversations.map((item) => [item.device.id, item.unread])));
  let row = $state<HTMLDivElement>();
  let width = $state(0);
  const slots = $derived(Math.floor(width / specValues["target-size"].dp));
  const paging = $derived(slots > 1 && devices.length > slots);
  const visible = $derived(Math.max(0, slots - (paging ? 1 : 0)));
  let atEnd = $state(false);

  function measure() {
    if (row) atEnd = row.scrollLeft + row.clientWidth >= row.scrollWidth - 1;
  }

  function page() {
    if (!row) return;
    row.scrollTo({ left: atEnd ? 0 : row.scrollLeft + row.clientWidth, behavior: smoothScroll() });
  }

  $effect(() => {
    void app.activeDeviceId;
    void visible;
    const element = row;
    if (!element) return;
    const frame = requestAnimationFrame(() => {
      element.scrollLeft = 0;
      measure();
    });
    return () => cancelAnimationFrame(frame);
  });
</script>

<div bind:clientWidth={width} class="flex items-center">
  {#if visible && devices.length}
    <div
      class="row flex shrink-0 overflow-x-auto snap-x snap-mandatory"
      bind:this={row}
      data-no-drag
      style:width="calc({Math.min(visible, devices.length)} * var(--md-spec-target-size))"
      role="group"
      aria-label="Other devices online"
      onscroll={measure}
    >
      {#each devices as device (device.id)}
        <span class="snap-start grid shrink-0 place-items-center size-(--md-spec-target-size)">
          <PeerChip
            {device}
            unread={unread.get(device.id) ?? 0}
            onclick={() => app.openConversation(device.id)}
          />
        </span>
      {/each}
    </div>
    {#if paging}
      <IconButton title={atEnd ? "First devices" : "More devices"} onclick={page}>
        <Icon name={atEnd ? "first_page" : "chevron_right"} size={20} />
      </IconButton>
    {/if}
  {/if}
</div>

<style>
  .row {
    scrollbar-width: none;
  }
  .row::-webkit-scrollbar {
    display: none;
  }
</style>
