<!--
  The conversation list as a modal navigation drawer, for windows too narrow
  to give it a pane (Components/Navigation-Drawer.txt: 360dp wide at most,
  surface-container-low, level 1, large corners on the trailing side).
  It opens with focus on the open conversation. Choosing a conversation, the
  scrim or Escape closes it; the layer, its focus trap and its motion are
  Overlay's.
-->
<script lang="ts">
  import Overlay from "$lib/ui/Overlay.svelte";
  import ConversationList from "../features/conversations/ConversationList.svelte";

  interface Props {
    open: boolean;
    search: boolean;
    transfers: import("$lib/chat/progress-tracker.svelte").ProgressTracker;
  }

  let { open = $bindable(false), search, transfers }: Props = $props();
</script>

<Overlay
  bind:open
  placement="start"
  aria-label="Devices and conversations"
  class="nav-drawer bg-surface-container-low shadow-level1"
  initialFocus={search ? "input" : "[aria-current]"}
>
  {#snippet children({ close })}
    <ConversationList {transfers} onselect={close} />
  {/snippet}
</Overlay>

<style>
  /* The surface belongs to Overlay; only its size and shape are set here. A
     drawer never covers the whole window: a strip of scrim stays to close it. */
  :global(.nav-drawer) {
    inline-size: min(
      var(--md-comp-navigation-drawer-container-width),
      calc(100% - var(--md-sys-measurement-space700))
    );
    /* md.comp.navigation-drawer.container.shape: the large corner, trailing side. */
    border-start-end-radius: var(--md-sys-shape-corner-large);
    border-end-end-radius: var(--md-sys-shape-corner-large);
    overflow: hidden;
  }
</style>
