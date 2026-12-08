<!--
  One conversation in the list: who it is with, its newest message (or an
  unsent draft), when that was, and how many messages are unread.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import PeerAvatar from "../peers/PeerAvatar.svelte";
  import { messagePreview } from "$lib/chat/message-reducers";
  import { formatListTime } from "$lib/chat/timeline";
  import type { Conversation, Draft } from "$lib/state/model";
  import { peerRouteLabel } from "$lib/utils/peer-utils";

  interface Props {
    conversation: Conversation;
    selected: boolean;
    /** What is typed or attached but not sent; shown instead of the last message. */
    draft?: Draft;
    onselect: () => void;
  }

  let { conversation, selected, draft, onselect }: Props = $props();

  const device = $derived(conversation.device);
  const preview = $derived.by(() => {
    const { last } = conversation;
    if (!last) return device.online ? peerRouteLabel(device) : "";
    const text = messagePreview(last);
    return last.direction === "sent" ? `You: ${text}` : text;
  });
</script>

<button
  class="item"
  class:item-selected={selected}
  onclick={onselect}
  aria-current={selected ? "true" : undefined}
>
  <PeerAvatar
    name={device.alias}
    color={device.color}
    icon={device.avatarIcon}
    size="xl"
    {selected}
    online={device.online}
  />
  <span class="body">
    <span class="line">
      <span class="name">{device.alias}</span>
      {#if conversation.last}
        <span class="time" class:time-unread={conversation.unread > 0}>
          {formatListTime(conversation.last.timestamp)}
        </span>
      {/if}
    </span>
    <span class="line">
      {#if draft && (draft.text.trim() || draft.files.length) && !selected}
        <span class="preview">
          <span class="draft">Draft:</span>
          {draft.text.trim() ||
            `${draft.files.length} attachment${draft.files.length === 1 ? "" : "s"}`}
        </span>
      {:else}
        <span class="preview">{preview}</span>
      {/if}
      {#if conversation.unread > 0}
        <span class="badge" aria-label="{conversation.unread} unread">
          {conversation.unread > 99 ? "99+" : conversation.unread}
        </span>
      {:else if device.online && device.network}
        <span class="route" title={peerRouteLabel(device)}>
          <Icon name={device.network === "tailscale" ? "vpn_lock" : "lan"} size={14} />
        </span>
      {/if}
    </span>
  </span>
</button>

<style>
  .item {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    padding: 10px 12px;
    border: none;
    border-radius: 24px;
    background: transparent;
    color: var(--md-sys-color-on-surface);
    font: inherit;
    text-align: left;
    cursor: pointer;
    --avatar-ring: var(--md-sys-color-surface-container-low);
    transition: background-color 150ms ease-out;
  }
  .item:hover {
    background: color-mix(in srgb, var(--md-sys-color-on-surface) 6%, transparent);
  }
  .item-selected,
  .item-selected:hover {
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
    --avatar-ring: var(--md-sys-color-secondary-container);
  }
  .body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .line {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .name {
    flex: 1;
    min-width: 0;
    font-size: 15px;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .time {
    flex-shrink: 0;
    font-size: 12px;
    color: var(--md-sys-color-on-surface-variant);
  }
  .time-unread {
    color: var(--md-sys-color-primary);
    font-weight: 600;
  }
  .preview {
    flex: 1;
    min-width: 0;
    font-size: 13px;
    color: var(--md-sys-color-on-surface-variant);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .item-selected .preview,
  .item-selected .time {
    color: inherit;
    opacity: 0.8;
  }
  .draft {
    color: var(--md-sys-color-error);
    font-weight: 500;
  }
  .badge {
    flex-shrink: 0;
    min-width: 22px;
    height: 22px;
    padding: 0 7px;
    border-radius: 11px;
    font-size: 12px;
    font-weight: 700;
    line-height: 22px;
    text-align: center;
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
  }
  .route {
    display: flex;
    color: var(--md-sys-color-on-surface-variant);
    opacity: 0.8;
  }
</style>
