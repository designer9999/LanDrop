<!--
  The line under a message that did not make it: ours says so and offers
  Retry, a received batch says what is missing.
-->
<script lang="ts">
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";

  interface Props {
    /** One of our own messages (it can be sent again). */
    mine: boolean;
    error?: string;
    onretry: () => void;
  }

  let { mine, error, onretry }: Props = $props();
</script>

{#if mine}
  <div class="failure failure-sent type-body-small" role="status">
    <Icon name="error" size={16} />
    <span>{error === "Cancelled" ? "Cancelled" : "Not delivered"}</span>
    <Button variant="text" size="xsmall" onclick={onretry}>Retry</Button>
  </div>
{:else}
  <div class="failure type-body-small" role="status">
    <Icon name="warning" size={16} />
    <span>{error ?? "Some files did not arrive"}</span>
  </div>
{/if}

<style>
  .failure {
    display: flex;
    align-items: center;
    gap: var(--md-sys-measurement-space50);
    padding-inline: var(--md-sys-measurement-space50);
    color: var(--md-sys-color-on-surface-variant);
  }
  .failure-sent {
    color: var(--md-sys-color-error);
  }
</style>
