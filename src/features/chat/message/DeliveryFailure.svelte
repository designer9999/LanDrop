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
    class="flex items-center gap-1 px-1 type-body-small {failure.kind === 'unconfirmed'
      ? 'text-on-surface-variant'
      : 'text-error'}"
    role="status"
  >
    <Icon name={failure.kind === "unconfirmed" ? "help" : "error"} size={16} />
    <span class="min-w-0">{failure.label}</span>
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
  <div class="flex items-center gap-1 px-1 type-body-small text-on-surface-variant" role="status">
    <Icon name="warning" size={16} />
    <span>{error ?? "Some files did not arrive"}</span>
  </div>
{/if}
