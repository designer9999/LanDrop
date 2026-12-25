<!--
  One message: the bubble and what goes in it, in this order — reply quote,
  media grid, voice notes and other audio, files, live transfer progress,
  selectable rich text, and the time/delivery line — with reactions and a
  failure line beneath, and quick actions beside it. Right-click, long-press or the keyboard menu key opens the
  full menu. Each part is its own component in this folder.

  A bubble is not a Material component: its measures are the app's own
  (`--app-bubble-*` in tokens.ts). Sent and received differ by side, by
  delivery mark and by colour. The parts take their colours from the bubble:
  it sets `color`, and publishes `--bubble-container`, `--bubble-content`,
  `--bubble-meta` and an accent pair (`--bubble-accent`, `--bubble-on-accent`)
  for the few that need more than the text colour.
-->
<script lang="ts">
  import { onDestroy } from "svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import AudioMessage from "./AudioMessage.svelte";
  import DeliveryFailure from "./DeliveryFailure.svelte";
  import FileList from "./FileList.svelte";
  import HoverActions from "./HoverActions.svelte";
  import MediaGrid from "./MediaGrid.svelte";
  import MessageMeta from "./MessageMeta.svelte";
  import ReactionRow from "./ReactionRow.svelte";
  import Emoji from "$lib/ui/Emoji.svelte";
  import { animatedGlyph, EMOJI } from "$lib/chat/emoji";
  import ReplyQuote from "./ReplyQuote.svelte";
  import RichText from "./RichText.svelte";
  import TransferProgress from "./TransferProgress.svelte";
  import { messagePreview } from "$lib/chat/message-reducers";
  import { getAppState } from "$lib/state/app-state.svelte";
  import type { MessageEntry, MessageProgress } from "$lib/state/model";
  import { menu } from "$lib/ui/menu-state.svelte";
  import { describeSendFailure } from "$lib/chat/delivery";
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
    /** This message is the list's stop in the Tab order. */
    current?: boolean;
    /** The search being run: what matches it in the text is marked. */
    query?: string;
    peerAlias: string;
  }

  let {
    message,
    position,
    replyTarget,
    progress,
    highlighted = false,
    current = false,
    query = "",
    peerAlias,
  }: Props = $props();

  const app = getAppState();
  const chat = getChatContext();

  const selecting = $derived(chat.selection.size > 0);
  const selected = $derived(chat.selection.has(message.id));
  const mine = $derived(message.direction === "sent");
  // Attachments by kind: each kind has its own part below.
  const attachments = $derived(message.attachments ?? []);
  const media = $derived(attachments.filter((a) => a.type === "image" || a.type === "video"));
  const audio = $derived(attachments.filter((a) => a.type === "audio"));
  const files = $derived(attachments.filter((a) => a.type === "file" || a.type === "folder"));
  const receiving = $derived(message.status === "receiving" && attachments.length === 0);
  const bigEmoji = $derived(
    attachments.length === 0 && !message.replyTo && isEmojiOnly(message.text),
  );
  const animated = $derived(bigEmoji && !query ? animatedGlyph(message.text) : undefined);
  let replay = $state(0);
  /** Nothing follows the media: the time is drawn over its corner. */
  const mediaLast = $derived(
    media.length > 0 &&
      audio.length === 0 &&
      files.length === 0 &&
      !message.text &&
      !progress &&
      !message.deleted,
  );
  /** Nothing follows the audio: the time sits at the end of its last time row. */
  const audioLast = $derived(
    audio.length > 0 && files.length === 0 && !message.text && !progress && !message.deleted,
  );
  const failed = $derived(message.status === "failed" && !message.deleted);
  /** It may have arrived: the bubble keeps its colours, the line under it says so. */
  const unconfirmed = $derived(failed && describeSendFailure(message.error).kind === "unconfirmed");

  let bubbleEl: HTMLDivElement | undefined = $state();
  /**
   * The pointer has been over this row. Only then, or while the row is the
   * list's Tab stop, are its quick actions made: they cannot be seen before,
   * and making them for every row was a third of the time a conversation took
   * to open.
   */
  let hovered = $state(false);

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

{#snippet meta()}
  <MessageMeta {message} />
{/snippet}

<!-- The handler only prepares the quick actions; they are buttons of their own. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="row"
  class:row-sent={mine}
  class:selecting
  class:selected
  class:row-first={position === "solo" || position === "first"}
  data-message-id={message.id}
  onpointerenter={(event) => {
    // A finger does not hover; a mouse and a pen do.
    if (event.pointerType !== "touch") hovered = true;
  }}
>
  {#if selecting}
    <button
      type="button"
      role="checkbox"
      aria-checked={selected}
      aria-label="Select {mine ? 'your message' : peerAlias}, {messagePreview(message)}"
      class="select-message focus-ring-inner"
      data-bubble
      tabindex={current ? 0 : -1}
      onclick={() => chat.select(message.id)}
    >
      <Icon name={selected ? "check_box" : "check_box_outline_blank"} filled={selected} />
    </button>
  {/if}
  <div class="stack" class:stack-media={media.length > 0 && !message.deleted} inert={selecting}>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      bind:this={bubbleEl}
      class="bubble bubble-{position}"
      class:bubble-sent={mine}
      class:bubble-has-media={media.length > 0 && !message.deleted}
      class:bubble-bare={bigEmoji}
      class:bubble-deleted={message.deleted}
      class:bubble-failed={failed && mine && !unconfirmed}
      class:bubble-highlight={highlighted}
      role="article"
      tabindex={current ? 0 : -1}
      aria-label="{mine ? 'You' : peerAlias}, {formatTime(message.timestamp)}"
      data-bubble={selecting ? undefined : ""}
      oncontextmenu={handleContextMenu}
      onpointerdown={press.down}
      onpointerup={press.cancel}
      onpointercancel={press.cancel}
      onpointermove={press.move}
      onkeydown={handleKeydown}
    >
      {#if message.deleted}
        <div class="part part-line">
          <span class="note"><Icon name="block" size={20} />Message deleted</span>
          {@render meta()}
        </div>
      {:else}
        {#if message.replyTo}
          <div class="part">
            <ReplyQuote
              target={replyTarget}
              preview={message.replyPreview}
              {peerAlias}
              onreveal={() => message.replyTo && chat.revealMessage(message.replyTo)}
            />
          </div>
        {/if}

        <!-- Attachments, one part per kind. -->
        {#if media.length > 0}
          <div class="media">
            <MediaGrid items={media} onopen={(item) => chat.openMedia(message.id, item.path)} />
            {#if mediaLast}
              <span class="media-meta media-veil">{@render meta()}</span>
            {/if}
          </div>
        {/if}

        {#if audio.length > 0}
          <div class="part part-audio">
            {#each audio as item, index (item.path)}
              <AudioMessage
                attachment={item}
                key="{message.id}|{item.path}"
                trailing={audioLast && index === audio.length - 1 ? meta : undefined}
              />
            {/each}
          </div>
        {/if}

        {#if files.length > 0}
          <div class="part">
            <FileList {files} {query} onopen={(file) => chat.openFilePreview(file.path)} />
          </div>
        {/if}

        {#if progress || receiving || (mine && message.status === "sending" && message.sendPaths?.length)}
          <div class="part">
            <TransferProgress
              {progress}
              sending={mine}
              oncancel={() => void chat.controller.cancel(message.id)}
            />
          </div>
        {/if}

        {#if message.text}
          <div class="part" class:text-emoji={bigEmoji}>
            {#if animated}
              <button
                class="animate-emoji rounded-full cursor-pointer"
                type="button"
                aria-label={"Replay " + EMOJI[animated][0] + " emoji"}
                onclick={() => replay++}
              >
                {#key animated + replay}<Emoji emoji={animated} play />{/key}
              </button>
              {@render meta()}
            {:else}
              <RichText text={message.text} {query} trailing={meta} />
            {/if}
          </div>
        {:else if !mediaLast && !audioLast}
          <div class="part part-meta">{@render meta()}</div>
        {/if}
      {/if}
    </div>

    {#if message.reactions}
      <ReactionRow reactions={message.reactions} {peerAlias} onreact={react} />
    {/if}

    {#if failed}
      <DeliveryFailure
        {mine}
        error={message.error}
        onretry={() => void chat.controller.retry(message.id)}
      />
    {/if}
  </div>

  {#if !selecting && !message.deleted && message.status !== "receiving"}
    <div class="actions">
      {#if hovered || current}
        <HoverActions
          myReaction={message.reactions?.mine}
          onreact={react}
          onreply={reply}
          onmore={(anchor) => menu.openAt(anchor, menuEntries())}
        />
      {/if}
    </div>
  {/if}
</div>

<style>
  .row {
    display: flex;
    align-items: center;
    gap: var(--md-sys-measurement-space50);
    padding-block: calc(var(--app-bubble-gap) / 2);
    content-visibility: auto;
    /* A one-line bubble, until the row has been laid out once. */
    contain-intrinsic-size: auto
      calc(
        var(--md-sys-typescale-body-large-line-height) + 2 * var(--app-bubble-padding-block) +
          var(--app-bubble-gap)
      );
  }
  .row.selecting {
    position: relative;
    min-height: var(--md-spec-target-size);
    padding-inline-start: var(--md-spec-target-size);
    border-radius: var(--md-sys-shape-corner-medium);
  }
  .row.selected {
    background: var(--md-sys-color-secondary-container);
  }
  .select-message {
    position: absolute;
    inset: 0;
    z-index: var(--app-layer-raised);
    display: flex;
    align-items: center;
    padding-inline-start: var(--md-sys-measurement-space150);
    color: var(--md-sys-color-primary);
    cursor: pointer;
    border-radius: inherit;
  }
  .row-sent {
    flex-direction: row-reverse;
  }
  .row-first {
    margin-block-start: calc(var(--app-bubble-group-gap) - var(--app-bubble-gap));
  }
  .stack {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--md-sys-measurement-space50);
    min-inline-size: 0;
    max-inline-size: min(calc(var(--app-bubble-max-share) * 100%), var(--app-bubble-max-width));
  }
  .row-sent .stack {
    align-items: flex-end;
  }
  /* Pictures set the bubble's width; a caption wraps under them. The width is
     the stack's: a share of a stack as wide as its content would be nothing
     until the picture is there, and the bubble would open when it loads. */
  .stack-media {
    inline-size: var(--app-bubble-media-width);
  }

  /* ── The bubble ── */
  .bubble {
    --bubble-container: var(--md-sys-color-surface-container-high);
    --bubble-content: var(--md-sys-color-on-surface);
    --bubble-meta: var(--md-sys-color-on-surface-variant);
    --bubble-accent: var(--md-sys-color-primary);
    --bubble-on-accent: var(--md-sys-color-on-primary);
    --_corner: var(--app-bubble-corner);
    --_joined: var(--app-bubble-corner-joined);
    position: relative;
    display: flex;
    flex-direction: column;
    max-inline-size: 100%;
    border-radius: var(--_corner);
    background-color: var(--bubble-container);
    color: var(--bubble-content);
    font: var(--md-sys-typescale-body-large);
    letter-spacing: var(--md-sys-typescale-body-large-tracking);
    overflow: clip;
    user-select: text;
    cursor: auto;
    /* The mark a reply quote leaves on the message it scrolled to. */
    outline: var(--md-sys-state-focus-indicator-thickness) solid transparent;
    outline-offset: var(--md-sys-state-focus-indicator-outer-offset);
    transition: outline-color var(--app-motion-spring-slow-effects);
  }
  .bubble-sent {
    --bubble-container: var(--md-sys-color-primary-container);
    --bubble-content: var(--md-sys-color-on-primary-container);
    --bubble-meta: var(--md-sys-color-on-primary-container);
    /* On a coloured bubble the accent is its own pair, inverted. */
    --bubble-accent: var(--bubble-content);
    --bubble-on-accent: var(--bubble-container);
  }
  .bubble-failed {
    border: var(--md-comp-divider-thickness) solid var(--md-sys-color-error);
  }
  .bubble:focus-visible {
    outline-color: var(--md-sys-color-secondary);
  }
  .bubble-highlight {
    outline-color: var(--md-sys-color-primary);
  }

  /* Within a group the corners on the sender's side are tight where two
     bubbles meet: the leading side for received, the trailing side for sent. */
  .bubble-first:not(.bubble-sent) {
    border-end-start-radius: var(--_joined);
  }
  .bubble-middle:not(.bubble-sent) {
    border-start-start-radius: var(--_joined);
    border-end-start-radius: var(--_joined);
  }
  .bubble-last:not(.bubble-sent) {
    border-start-start-radius: var(--_joined);
  }
  .bubble-sent.bubble-first {
    border-end-end-radius: var(--_joined);
  }
  .bubble-sent.bubble-middle {
    border-start-end-radius: var(--_joined);
    border-end-end-radius: var(--_joined);
  }
  .bubble-sent.bubble-last {
    border-start-end-radius: var(--_joined);
  }

  .bubble-has-media {
    inline-size: 100%;
  }
  /* A few emoji on their own: no container. */
  .bubble-bare {
    --bubble-content: var(--md-sys-color-on-surface);
    --bubble-meta: var(--md-sys-color-on-surface-variant);
    background-color: transparent;
  }
  .bubble-deleted {
    --bubble-content: var(--md-sys-color-on-surface-variant);
    --bubble-meta: var(--md-sys-color-on-surface-variant);
    border: var(--md-comp-divider-thickness) dashed var(--md-sys-color-outline-variant);
    background-color: transparent;
  }

  /* ── Parts: padded like the bubble, except media, which fills it ── */
  .part {
    padding-inline: var(--app-bubble-padding-inline);
  }
  .bubble > :first-child:not(.media) {
    padding-block-start: var(--app-bubble-padding-block);
  }
  .bubble > :last-child:not(.media) {
    padding-block-end: var(--app-bubble-padding-block);
  }
  .bubble > * + * {
    margin-block-start: var(--md-sys-measurement-space75);
  }
  .bubble-bare .part {
    padding: 0 var(--md-sys-measurement-space50);
  }

  .media {
    position: relative;
  }
  .media-meta {
    position: absolute;
    inset-block-end: var(--md-sys-measurement-space100);
    inset-inline-end: var(--md-sys-measurement-space100);
    display: inline-flex;
    padding: var(--md-sys-measurement-space25) var(--md-sys-measurement-space100);
    border-radius: var(--md-sys-shape-corner-full);
    /* The veil sets the colour; the meta line follows it. */
    --bubble-meta: currentColor;
  }

  .part-audio {
    display: flex;
    flex-direction: column;
    gap: var(--md-sys-measurement-space100);
    /* The play button sits a little closer to the bubble's edge than text. */
    padding-inline-start: var(--app-bubble-padding-block);
  }

  .part-line {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--md-sys-measurement-space200);
  }
  .part-meta {
    display: flex;
    justify-content: flex-end;
  }
  .note {
    display: inline-flex;
    align-items: center;
    gap: var(--md-sys-measurement-space100);
    color: var(--bubble-meta);
  }
  .bubble-deleted .note {
    font-style: italic;
  }
  .text-emoji {
    --rich-text-line-height: var(--md-sys-typescale-display-small-line-height);
    font: var(--md-sys-typescale-display-small);
  }
  .animate-emoji {
    font: var(--md-sys-typescale-display-large);
    padding: var(--md-sys-measurement-space100);
    margin-inline-end: var(--md-sys-measurement-space50);
  }

  /* The quick actions show while the pointer or the focus is on the message.
     Their room, three extra small icon buttons, is kept before they are made,
     so that a bubble next to them does not change its width. */
  .actions {
    flex-shrink: 0;
    inline-size: calc(
      3 *
        (
          var(--md-comp-icon-button-xsmall-icon-size) + 2 *
            var(--md-comp-icon-button-xsmall-default-leading-space)
        )
    );
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--app-motion-spring-fast-effects);
  }
  .row:hover .actions,
  .row:focus-within .actions {
    opacity: 1;
    pointer-events: auto;
  }

  @media (hover: none) {
    /* Touch: long-press opens the message menu (with Copy text) instead of
       starting a native selection under it, and there is nothing to hover. */
    .bubble {
      user-select: none;
      -webkit-user-select: none;
      -webkit-touch-callout: none;
    }
    .actions {
      display: none;
    }
  }
</style>
