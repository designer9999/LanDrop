<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { notify } from "$lib/state/snackbar.svelte";
  import type { MessageEntry } from "$lib/state/model";
  let {
    selected,
    onclose,
    ondelete,
  }: { selected: MessageEntry[]; onclose: () => void; ondelete: () => void } = $props();
  const app = getAppState();
  const available = $derived(selected.filter((message) => !message.deleted));
  const starred = $derived(available.every((message) => message.starred));

  function star() {
    const next = !starred;
    const changed = new Set(available.filter((m) => !!m.starred !== next).map((m) => m.id));
    app.messages.setStarred(changed, next);
    onclose();
    notify(next ? "Selection starred" : "Stars removed", () =>
      app.messages.setStarred(changed, !next),
    );
  }
</script>

<header class="app-bar bg-secondary-container text-on-secondary-container enter-fade">
  <IconButton inherit title="Cancel selection" onclick={onclose}><Icon name="close" /></IconButton>
  <h2 class="flex-1 type-title-medium" role="status">{selected.length} selected</h2>
  {#if available.length}
    <IconButton inherit title={starred ? "Unstar selected" : "Star selected"} onclick={star}>
      <Icon name="star" filled={starred} />
    </IconButton>
  {/if}
  <IconButton
    inherit
    title="Delete selected messages"
    disabled={!selected.length}
    onclick={ondelete}
  >
    <Icon name="delete" />
  </IconButton>
</header>
