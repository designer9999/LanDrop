<!--
  The small print of a message: edited, starred, the time, and for our own
  messages the delivery state. One line of body-small in the bubble's meta
  colour (`--bubble-meta`), at full strength so it keeps its contrast. The
  delivery states differ by icon, not by colour.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import { tooltip } from "$lib/ui/tooltip-state.svelte";
  import { describeSendFailure } from "$lib/chat/delivery";
  import { formatTime } from "$lib/chat/timeline";
  import type { MessageEntry, MessageStatus } from "$lib/state/model";

  interface Props {
    message: MessageEntry;
  }

  let { message }: Props = $props();

  const STATUS: Partial<Record<MessageStatus, { icon: string; label: string }>> = {
    sending: { icon: "schedule", label: "Sending" },
    sent: { icon: "check", label: "Sent" },
    delivered: { icon: "done_all", label: "Delivered" },
    failed: { icon: "error", label: "Not delivered" },
  };

  const status = $derived.by(() => {
    if (message.direction !== "sent" || message.deleted || !message.status) return undefined;
    // Sent, but its receipt never came back: maybe delivered, maybe not.
    if (message.status === "failed" && describeSendFailure(message.error).kind === "unconfirmed") {
      return { icon: "help", label: "Delivery not confirmed" };
    }
    return STATUS[message.status];
  });
</script>

<span class="meta type-body-small">
  {#if message.editedAt && !message.deleted}<span>Edited</span>{/if}
  {#if message.starred}
    <span class="meta-icon" role="img" aria-label="Starred">
      <Icon name="star" size={16} filled />
    </span>
  {/if}
  <time datetime={message.timestamp}>{formatTime(message.timestamp)}</time>
  {#if status}
    <span
      class="meta-icon"
      role="img"
      aria-label={status.label}
      {@attach tooltip(() => status?.label)}
    >
      <Icon name={status.icon} size={16} />
    </span>
  {/if}
</span>

<style>
  .meta {
    display: inline-flex;
    align-items: center;
    gap: var(--md-sys-measurement-space50);
    color: var(--bubble-meta, var(--md-sys-color-on-surface-variant));
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    user-select: none;
  }
  .meta-icon {
    display: inline-flex;
  }
</style>
