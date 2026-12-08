<!--
  What the composer is doing besides writing a new message: replying to one,
  or editing one. The top of the composer's own container.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import { messagePreview } from "$lib/chat/message-reducers";
  import { plainText } from "../plain-text";
  import type { MessageEntry } from "$lib/state/model";

  interface Props {
    /** The message being edited; takes precedence over a reply. */
    editing: MessageEntry | null;
    replying: MessageEntry | null;
    peerAlias: string;
    oncancel: () => void;
  }

  let { editing, replying, peerAlias, oncancel }: Props = $props();

  const title = $derived(
    editing
      ? "Editing your message"
      : `Replying to ${replying?.direction === "sent" ? "yourself" : peerAlias}`,
  );
</script>

<div class="banner enter-rise" role="status">
  <span class="banner-icon"><Icon name={editing ? "edit" : "reply"} /></span>
  <div class="banner-text">
    <span class="banner-title type-label-large">{title}</span>
    <span class="banner-preview type-body-medium">
      {plainText(messagePreview(editing ?? replying ?? undefined))}
    </span>
  </div>
  <IconButton
    title="{editing ? 'Cancel edit' : 'Cancel reply'} (Esc)"
    aria-label={editing ? "Cancel edit" : "Cancel reply"}
    onclick={oncancel}
  >
    <Icon name="close" />
  </IconButton>
</div>

<style>
  .banner {
    display: flex;
    align-items: center;
    gap: var(--md-sys-measurement-space150);
    padding-inline: var(--md-sys-measurement-space200) var(--md-sys-measurement-space50);
  }
  .banner-icon {
    display: inline-flex;
    color: var(--md-sys-color-primary);
  }
  .banner-text {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-inline-size: 0;
  }
  .banner-title {
    color: var(--md-sys-color-primary);
  }
  .banner-preview {
    overflow: hidden;
    color: var(--md-sys-color-on-surface-variant);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
