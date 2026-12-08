<!--
  One message: the bubble and what goes in it, in this order — reply quote,
  media grid, files, live transfer progress, selectable rich text, and the
  time/delivery line — with reactions and a failure line beneath, and quick
  actions beside it. Right-click, long-press or the keyboard menu key opens the
  full menu. Each part is its own component in this folder.
-->
<script lang="ts">
  import { onDestroy } from "svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import DeliveryFailure from "./DeliveryFailure.svelte";
  import FileList from "./FileList.svelte";
  import HoverActions from "./HoverActions.svelte";
  import MediaGrid from "./MediaGrid.svelte";
  import MessageMeta from "./MessageMeta.svelte";
  import ReactionRow from "./ReactionRow.svelte";
  import ReplyQuote from "./ReplyQuote.svelte";
  import RichText from "./RichText.svelte";
  import TransferProgress from "./TransferProgress.svelte";
  import { getAppState } from "$lib/state/app-state.svelte";
  import type { MessageEntry, MessageProgress } from "$lib/state/model";
  import { menu } from "$lib/ui/menu-state.svelte";
  import { isEmojiOnly } from "$lib/chat/rich-text";
  import { formatTime, type BubblePosition } from "$lib/chat/timeline";
  import { getChatContext } from "../chat-context";
  import { messageMenuEntries } from "../message-actions";
  import { LongPress } from "./long-press";

  interface Props {
    message: MessageEntry;
    position: BubblePosition;
    replyTarget?: MessageEntry;
    progress?: MessageProgress;
    highlighted?: boolean;
    peerAlias: string;
  }

  let {
    message,
    position,
    replyTarget,
    progress,
    highlighted = false,
    peerAlias,
  }: Props = $props();

  const app = getAppState();
  const chat = getChatContext();

  const mine = $derived(message.direction === "sent");
  // Attachments by kind: each kind has its own part below.
  const attachments = $derived(message.attachments ?? []);
  const media = $derived(attachments.filter((a) => a.type === "image" || a.type === "video"));
  const files = $derived(attachments.filter((a) => a.type === "file" || a.type === "folder"));
  const mediaOnly = $derived(media.length > 0 && files.length === 0 && !message.text);
  const bigEmoji = $derived(
    attachments.length === 0 && !message.replyTo && isEmojiOnly(message.text),
  );

  let bubbleEl: HTMLDivElement | undefined = $state();

  function menuEntries() {
    return messageMenuEntries(message, app, chat);
  }

  /** Context menu at a point; focus goes back to the bubble when it closes. */
  function openMenu(x: number, y: number) {
    menu.open(x, y, menuEntries(), bubbleEl);
  }

  function handleContextMenu(event: MouseEvent) {
    // Ours replaces the browser menu everywhere in the bubble: it includes Copy.
    event.preventDefault();
    openMenu(event.clientX, event.clientY);
  }

  const press = new LongPress((x, y) => {
    navigator.vibrate?.(10);
    openMenu(x, y);
  });
  onDestroy(press.cancel);

  function handleKeydown(event: KeyboardEvent) {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      const rect = bubbleEl?.getBoundingClientRect();
      if (rect) openMenu(rect.left + 16, rect.bottom);
    }
  }

  function react(emoji: string) {
    void chat.controller.react(message.id, emoji);
  }

  function reply() {
    app.draft.setReplyTo(message.id);
    chat.focusComposer();
  }
</script>

<div
  class="row"
  class:row-mine={mine}
  class:row-gap={position === "solo" || position === "first"}
  data-message-id={message.id}
>
  <div class="stack" class:stack-mine={mine}>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      bind:this={bubbleEl}
      class="bubble pos-{position}"
      class:bubble-mine={mine}
      class:bubble-media={mediaOnly}
      class:bubble-emoji={bigEmoji}
      class:bubble-deleted={message.deleted}
      class:bubble-failed={message.status === "failed"}
      class:bubble-highlight={highlighted}
      role="article"
      tabindex="0"
      aria-label="{mine ? 'You' : peerAlias}, {formatTime(message.timestamp)}"
      oncontextmenu={handleContextMenu}
      onpointerdown={press.down}
      onpointerup={press.cancel}
      onpointercancel={press.cancel}
      onpointermove={press.move}
      onkeydown={handleKeydown}
    >
      {#if message.deleted}
        <span class="deleted"><Icon name="block" size={16} />Message deleted</span>
      {:else}
        {#if message.replyTo}
          <ReplyQuote
            target={replyTarget}
            preview={message.replyPreview}
            {peerAlias}
            onreveal={() => message.replyTo && chat.revealMessage(message.replyTo)}
          />
        {/if}

        <!-- Attachments, one part per kind. A voice note or other audio
             attachment gets its own part here, next to media and files. -->
        {#if media.length > 0}
          <MediaGrid items={media} onopen={(item) => chat.openMedia(message.id, item.path)} />
        {/if}

        {#if files.length > 0}
          <FileList {files} onopen={(file) => chat.openFilePreview(file.path)} />
        {/if}

        {#if message.status === "receiving" && attachments.length === 0}
          <div class="receiving"><Icon name="downloading" size={18} />Receiving files…</div>
        {/if}

        {#if progress}
          <TransferProgress
            {progress}
            oncancel={mine && message.status === "sending"
              ? () => void chat.controller.cancel(message.id)
              : undefined}
          />
        {/if}

        {#if message.text}
          <div class="text" class:text-emoji={bigEmoji}>
            <RichText text={message.text} />
            <span class="meta-spacer" aria-hidden="true"></span>
          </div>
        {/if}
      {/if}

      <MessageMeta {message} overlay={mediaOnly} />
    </div>

    {#if message.reactions}
      <ReactionRow reactions={message.reactions} {mine} {peerAlias} onreact={react} />
    {/if}

    {#if message.status === "failed" && !(mine && message.deleted)}
      <DeliveryFailure
        {mine}
        error={message.error}
        onretry={() => void chat.controller.retry(message.id)}
      />
    {/if}
  </div>

  {#if !message.deleted && message.status !== "receiving"}
    <HoverActions
      {mine}
      myReaction={message.reactions?.mine}
      onreact={react}
      onreply={reply}
      onmore={(anchor) => menu.openAt(anchor, menuEntries())}
    />
  {/if}
</div>

<style>
  .row {
    position: relative;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 1px 12px;
    content-visibility: auto;
    contain-intrinsic-size: auto 52px;
  }
  .row-mine {
    flex-direction: row-reverse;
  }
  .row-gap {
    margin-top: 8px;
  }
  .stack {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    max-width: min(78%, 560px);
    min-width: 0;
  }
  .stack-mine {
    align-items: flex-end;
  }

  /* ── Bubble: expressive large radius, tighter on the joined side ── */
  .bubble {
    --r: 20px;
    --r-join: 6px;
    position: relative;
    min-width: 64px;
    max-width: 100%;
    padding: 8px 12px 7px;
    border-radius: var(--r);
    background: var(--md-sys-color-surface-container-high);
    color: var(--md-sys-color-on-surface);
    font-size: 14.5px;
    line-height: 1.45;
    user-select: text;
    cursor: auto;
    outline: none;
    transition:
      box-shadow 240ms ease-out,
      background-color 240ms ease-out;
  }
  .bubble:focus-visible {
    box-shadow: 0 0 0 3px var(--md-sys-color-primary);
  }
  .bubble-mine {
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
  }
  .bubble:not(.bubble-mine).pos-first {
    border-bottom-left-radius: var(--r-join);
  }
  .bubble:not(.bubble-mine).pos-middle {
    border-top-left-radius: var(--r-join);
    border-bottom-left-radius: var(--r-join);
  }
  .bubble:not(.bubble-mine).pos-last {
    border-top-left-radius: var(--r-join);
  }
  .bubble-mine.pos-first {
    border-bottom-right-radius: var(--r-join);
  }
  .bubble-mine.pos-middle {
    border-top-right-radius: var(--r-join);
    border-bottom-right-radius: var(--r-join);
  }
  .bubble-mine.pos-last {
    border-top-right-radius: var(--r-join);
  }
  .bubble-media {
    padding: 0;
    overflow: hidden;
    width: min(340px, 100%);
  }
  .bubble-emoji {
    background: transparent !important;
    padding: 0 2px;
  }
  .bubble-deleted {
    background: transparent;
    border: 1px dashed var(--md-sys-color-outline-variant);
    color: var(--md-sys-color-on-surface-variant);
  }
  .bubble-failed.bubble-mine {
    background: color-mix(
      in srgb,
      var(--md-sys-color-error-container) 55%,
      var(--md-sys-color-primary-container)
    );
  }
  .bubble-highlight {
    box-shadow: 0 0 0 3px var(--md-sys-color-tertiary);
    animation: flash 1.4s ease-out;
  }
  @keyframes flash {
    0%,
    30% {
      box-shadow: 0 0 0 6px color-mix(in srgb, var(--md-sys-color-tertiary) 60%, transparent);
    }
  }

  .deleted {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-style: italic;
    padding-right: 72px;
  }

  .receiving {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 2px 64px 2px 0;
    color: var(--md-sys-color-on-surface-variant);
  }

  .text {
    position: relative;
  }
  .text-emoji {
    font-size: 40px;
    line-height: 1.2;
  }
  /* Reserve room on the last line for the floating time/status. */
  .meta-spacer {
    display: inline-block;
    width: 64px;
    height: 1px;
  }
  @media (hover: none) {
    /* Touch: long-press opens the message menu (with Copy text) instead of
       starting a native selection under it. */
    .bubble {
      user-select: none;
      -webkit-user-select: none;
      -webkit-touch-callout: none;
    }
  }
</style>
