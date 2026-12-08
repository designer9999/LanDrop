<!--
  The small print in a bubble's corner: edited, starred, the time, and for our
  own messages the delivery state. The modifier selectors below look at
  classes set on the bubble (MessageBubble).
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import { formatTime } from "$lib/chat/timeline";
  import type { MessageEntry } from "$lib/state/model";

  interface Props {
    message: MessageEntry;
    /** Drawn over media instead of beside text. */
    overlay?: boolean;
  }

  let { message, overlay = false }: Props = $props();

  const mine = $derived(message.direction === "sent");
  const statusIcon = $derived(
    message.status === "sending"
      ? "schedule"
      : message.status === "delivered"
        ? "done_all"
        : message.status === "sent"
          ? "check"
          : message.status === "failed"
            ? "error"
            : null,
  );
  const statusLabel = $derived(
    message.status === "sending"
      ? "Sending"
      : message.status === "delivered"
        ? "Delivered"
        : message.status === "sent"
          ? "Sent"
          : message.status === "failed"
            ? "Not delivered"
            : "",
  );
</script>

<span class="meta" class:meta-overlay={overlay}>
  {#if message.editedAt && !message.deleted}<span>edited</span>{/if}
  {#if message.starred}<Icon name="star" size={12} />{/if}
  <time datetime={message.timestamp}>{formatTime(message.timestamp)}</time>
  {#if mine && statusIcon && !message.deleted}
    <span class="status status-{message.status}" title={statusLabel} aria-label={statusLabel}>
      <Icon name={statusIcon} size={14} />
    </span>
  {/if}
</span>

<style>
  .meta {
    position: absolute;
    right: 10px;
    bottom: 5px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    line-height: 1;
    opacity: 0.72;
    user-select: none;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .meta-overlay {
    right: 8px;
    bottom: 8px;
    padding: 3px 7px;
    border-radius: 10px;
    background: color-mix(in srgb, var(--md-sys-color-scrim) 55%, transparent);
    color: white;
    opacity: 1;
  }
  :global(.bubble-emoji) .meta {
    position: static;
    margin-left: 6px;
  }
  .status-delivered {
    color: var(--md-sys-color-primary);
  }
  :global(.bubble-mine) .status-delivered {
    color: inherit;
    opacity: 1;
  }
  .status-failed {
    color: var(--md-sys-color-error);
  }
</style>
