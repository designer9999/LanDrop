<!-- What the composer is doing besides writing a new message: replying to one, or editing one. -->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import { messagePreview } from "$lib/chat/message-reducers";
  import type { MessageEntry } from "$lib/state/model";

  interface Props {
    /** The message being edited; takes precedence over a reply. */
    editing: MessageEntry | null;
    replying: MessageEntry | null;
    peerAlias: string;
    oncancel: () => void;
  }

  let { editing, replying, peerAlias, oncancel }: Props = $props();
</script>

<div class="banner">
  <Icon name={editing ? "edit" : "reply"} size={20} />
  <div class="banner-body">
    <span class="banner-title">
      {editing
        ? "Edit message"
        : `Reply to ${replying?.direction === "sent" ? "yourself" : peerAlias}`}
    </span>
    <span class="banner-text">{messagePreview(editing ?? replying ?? undefined)}</span>
  </div>
  <button
    class="banner-close"
    onclick={oncancel}
    aria-label={editing ? "Cancel edit" : "Cancel reply"}
    title="Esc"
  >
    <Icon name="close" size={18} />
  </button>
</div>

<style>
  .banner {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 6px 8px 14px;
    border-radius: 16px;
    background: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-primary);
    animation: rise var(--md-spring-fast-spatial-dur) var(--md-spring-fast-spatial);
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }
  .banner-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    border-left: 3px solid var(--md-sys-color-primary);
    padding-left: 10px;
  }
  .banner-title {
    font-size: 12px;
    font-weight: 600;
  }
  .banner-text {
    font-size: 13px;
    color: var(--md-sys-color-on-surface-variant);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .banner-close {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border: none;
    border-radius: 18px;
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
    cursor: pointer;
  }
  .banner-close:hover {
    background: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
  }
</style>
