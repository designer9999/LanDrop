<!--
  One conversation in the list: who it is with, its newest message (or an
  unsent draft), when that was, and how many messages are unread. An
  expressive list item (Components/Lists.txt) with the avatar leading and the
  time above the unread badge trailing.
-->
<script lang="ts">
  import { transferSummary } from "$lib/chat/transfer-summary";
  import { describeSendFailure } from "$lib/chat/delivery";
  import Badge from "$lib/ui/Badge.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import ListItem from "$lib/ui/ListItem.svelte";
  import PeerAvatar from "../peers/PeerAvatar.svelte";
  import { voiceLabel } from "$lib/audio/voice";
  import { messagePreview } from "$lib/chat/message-reducers";
  import { plainText } from "$lib/chat/rich-text";
  import { formatListTime } from "$lib/chat/timeline";
  import type { Conversation, Draft, MessageProgress } from "$lib/state/model";
  import { peerRouteDescription, peerRouteLabel } from "$lib/utils/peer-utils";

  interface Props {
    conversation: Conversation;
    selected: boolean;
    /** What is typed or attached but not sent; shown instead of the last message. */
    draft?: Draft;
    progress?: MessageProgress;
    onselect: () => void;
  }

  let { conversation, selected, draft, progress, onselect }: Props = $props();

  const device = $derived(conversation.device);
  const last = $derived(conversation.last);
  const unread = $derived(conversation.unread);
  const draftText = $derived.by(() => {
    if (!draft || selected) return "";
    const text = plainText(draft.text);
    if (text) return text;
    const count = draft.files.length;
    const [only] = draft.files;
    if (count === 1 && only.voice) return voiceLabel(only.voice.durationMs);
    return count ? `${count} attachment${count === 1 ? "" : "s"}` : "";
  });
  const preview = $derived.by(() => {
    if (!last) return device.online ? `Ready · ${peerRouteLabel(device)}` : "No messages yet";
    if (progress) return transferSummary(progress, last.direction === "sent").label;
    if (last.status === "failed")
      return last.direction === "sent"
        ? describeSendFailure(last.error).label
        : "Incomplete transfer";
    const text = messagePreview(last);
    return last.direction === "sent" ? `You: ${text}` : text;
  });
  /** Everything the row shows, for a screen reader: it is one button. */
  const name = $derived(
    [
      device.alias,
      peerRouteDescription(device),
      unread > 0 ? `${unread} unread` : "",
      draftText ? `Draft: ${draftText}` : preview,
    ]
      .filter(Boolean)
      .join(", "),
  );
</script>

<ListItem
  lines={2}
  {selected}
  aria-label={name}
  onclick={onselect}
  class="conversation {selected ? 'conversation-selected' : ''}"
>
  {#snippet leading()}
    <PeerAvatar
      name={device.alias}
      color={device.color}
      icon={device.avatarIcon}
      {selected}
      online={device.online}
    />
  {/snippet}
  <span class:type-body-large-emphasized={unread > 0 || selected}>{device.alias}</span>
  {#snippet supporting()}
    {#if draftText}
      <span class="conversation-draft">Draft:</span>
      {draftText}
    {:else}
      <span
        class:text-error={last?.status === "failed"}
        class:type-body-medium-emphasized={!!progress}
      >
        {preview}
      </span>
    {/if}
  {/snippet}
  {#snippet trailing()}
    <span class="conversation-trailing">
      {#if last}
        <time class="type-label-small" class:conversation-time-unread={unread > 0}>
          {formatListTime(last.timestamp)}
        </time>
      {/if}
      {#if unread > 0}
        <Badge value={unread} max={99} />
      {:else if device.online && device.network}
        <Icon name={device.network === "tailscale" ? "vpn_lock" : "lan"} size={20} />
      {/if}
    </span>
  {/snippet}
</ListItem>

<style>
  /* The presence mark is cut out of the avatar in the colour of the row. */
  :global(.conversation) {
    --avatar-ring: var(--md-sys-color-surface);
  }
  :global(.conversation-selected) {
    --avatar-ring: var(--md-sys-color-secondary-container);
  }
  .conversation-draft {
    color: var(--md-sys-color-error);
    font-weight: var(--md-ref-typeface-weight-medium);
  }
  .conversation-trailing {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    justify-content: space-between;
    gap: var(--md-sys-measurement-space50);
    /* Two lines tall, like the text beside it. */
    min-block-size: calc(
      var(--md-sys-typescale-body-large-line-height) +
        var(--md-sys-typescale-body-medium-line-height)
    );
  }
  .conversation-time-unread {
    color: var(--md-sys-color-primary);
    font-weight: var(--md-ref-typeface-weight-semibold);
  }
</style>
