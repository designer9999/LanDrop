<!--
  The line under a message that did not make it: ours says what happened and
  offers Retry, a received batch says what is missing. An unconfirmed send is
  told apart from a failed one: it may well have arrived, and Retry is safe
  because the receiver merges a message sent again by its ID.
-->
<script lang="ts">
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import { tooltip } from "$lib/ui/tooltip-state.svelte";
  import { describeSendFailure } from "$lib/chat/delivery";

  interface Props {
    /** One of our own messages (it can be sent again). */
    mine: boolean;
    error?: string;
    onretry: () => void;
  }

  let { mine, error, onretry }: Props = $props();

  const failure = $derived(describeSendFailure(error));
</script>

{#if mine}
  <div
    class="failure failure-sent type-body-small"
    class:failure-unsure={failure.kind === "unconfirmed"}
    role="status"
  >
    <Icon name={failure.kind === "unconfirmed" ? "help" : "error"} size={16} />
    <span class="failure-label">{failure.label}</span>
    <Button
      variant="text"
      size="xsmall"
      aria-label={failure.retry ? `Retry. ${failure.retry}` : "Retry"}
      onclick={onretry}
      {@attach tooltip(() => failure.retry)}
    >
      Retry
    </Button>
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
  .failure-label {
    min-inline-size: 0;
  }
  .failure-sent {
    color: var(--md-sys-color-error);
  }
  /* Not knowing is not failing: the neutral colour, with the action still there. */
  .failure-unsure {
    color: var(--md-sys-color-on-surface-variant);
  }
</style>
