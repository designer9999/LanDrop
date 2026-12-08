<!--
  Conversation timeline: date separators, unread divider, grouped bubbles.
  Sticks to the newest message while you're at the bottom; otherwise shows a
  jump-to-latest button with the number of messages that arrived meanwhile.

  For the keyboard the list is one stop: the arrow keys, Home, End, Page Up
  and Page Down move between messages, and Tab walks through the controls of
  the focused message and then leaves the list (roving.ts).
-->
<script lang="ts">
  import { onDestroy, onMount, tick, untrack } from "svelte";
  import { duration } from "$lib/design/tokens";
  import Badge from "$lib/ui/Badge.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import { focusableWithin } from "$lib/ui/focus";
  import { smoothScroll } from "$lib/ui/motion";
  import MessageBubble from "./message/MessageBubble.svelte";
  import { getChatContext } from "./chat-context";
  import { isRovingKey, rovingStop, rovingTarget, tabDestination } from "./roving";
  import { getAppState } from "$lib/state/app-state.svelte";
  import type { MessageEntry } from "$lib/state/model";
  import { buildTimeline, trackArrivals, type ArrivalState } from "$lib/chat/timeline";

  interface Props {
    messages: readonly MessageEntry[];
    peerAlias: string;
    /** Search or starred filter: flat list, no auto-scroll. */
    filtered?: boolean;
    highlightId?: string | null;
    /** The search being run; the bubbles mark what matches it. */
    query?: string;
  }

  let { messages, peerAlias, filtered = false, highlightId = null, query = "" }: Props = $props();

  const app = getAppState();
  const chat = getChatContext();
  let scroller: HTMLDivElement | undefined = $state();
  let atBottom = $state(true);
  /**
   * Ids the reader has had in front of them at the bottom of the list. Received
   * messages outside it are what the jump button counts.
   */
  let seen = $state.raw<ReadonlySet<string>>(new Set());
  const unseen = $derived(
    atBottom || filtered
      ? 0
      : messages.filter((m) => m.direction === "received" && !seen.has(m.id)).length,
  );

  // Plain bookkeeping, never rendered.
  let seenFor: readonly MessageEntry[] | null = null;
  let arrivals: ArrivalState | null = null;
  /** A reveal() owns the scroll position until its smooth scroll has settled. */
  let revealing = false;
  let revealTimer: ReturnType<typeof setTimeout> | undefined;

  const timeline = $derived(
    buildTimeline(messages, {
      unreadAfter: filtered ? undefined : app.readMarkers.unreadAfter,
    }),
  );

  // ── Keyboard: one message at a time is the list's Tab stop ──
  /** The message focus was last on. */
  let stopId = $state<string | null>(null);
  const ids = $derived(messages.map((m) => m.id));
  const currentId = $derived(rovingStop(ids, stopId));

  function rowOf(target: EventTarget | null): HTMLElement | null {
    return target instanceof HTMLElement ? target.closest<HTMLElement>("[data-message-id]") : null;
  }

  function bubbleOf(id: string): HTMLElement | null {
    return (
      scroller?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"] [data-bubble]`) ??
      null
    );
  }

  /** Move focus out of the list, to the nearest thing Tab can reach on that side. */
  function leaveList(backward: boolean) {
    if (!scroller) return;
    const list = scroller;
    const outside = focusableWithin(document.body).filter((element) => !list.contains(element));
    const following = (element: HTMLElement) =>
      (list.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    const target = backward
      ? outside.findLast((element) => !following(element))
      : outside.find(following);
    target?.focus();
  }

  function handleKeydown(event: KeyboardEvent) {
    const row = rowOf(event.target);
    if (!row || event.defaultPrevented) return;
    if (event.key === "Tab") {
      const own = focusableWithin(row);
      const position = own.indexOf(document.activeElement as HTMLElement);
      const destination = tabDestination(own.length, position, event.shiftKey);
      if (destination === "inside") return;
      event.preventDefault();
      leaveList(destination === "before");
      return;
    }
    // The arrows belong to the bubble itself, not to a control or a video inside it.
    if (!isRovingKey(event.key) || !(event.target as HTMLElement).matches("[data-bubble]")) return;
    const target = rovingTarget(ids.length, ids.indexOf(row.dataset.messageId ?? ""), event.key);
    event.preventDefault();
    if (target !== null) bubbleOf(ids[target])?.focus();
  }

  function handleFocusIn(event: FocusEvent) {
    const row = rowOf(event.target);
    const id = row?.dataset.messageId;
    if (!row || !id || !scroller) return;
    const target = event.target as HTMLElement;
    const cameFromOutside =
      !(event.relatedTarget instanceof Node) || !scroller.contains(event.relatedTarget);
    // Tab into the list lands on whatever comes first in the document, which
    // may be a link in the oldest message: hand it to the list's stop instead.
    if (
      cameFromOutside &&
      id !== currentId &&
      !target.matches("[data-bubble]") &&
      target.matches(":focus-visible") &&
      currentId
    ) {
      bubbleOf(currentId)?.focus();
      return;
    }
    stopId = id;
  }

  /** Everything in the list has been shown (a filtered list is only part of it). */
  function markSeen() {
    if (filtered || seenFor === messages) return;
    seenFor = messages;
    seen = new Set(messages.map((m) => m.id));
  }

  function scrollToBottom(smooth = false) {
    if (!scroller) return;
    markSeen();
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: smooth ? smoothScroll() : "auto" });
  }

  function handleScroll() {
    if (!scroller) return;
    const { scrollTop, scrollHeight, clientHeight } = scroller;
    atBottom = scrollHeight - scrollTop - clientHeight < 80;
    if (atBottom) markSeen();
  }

  // A conversation was opened (the list is created anew for each one): land on
  // the unread divider, or on the newest message.
  onMount(() => {
    markSeen();
    const divider = scroller?.querySelector<HTMLElement>("[data-unread]");
    if (divider && scroller) {
      scroller.scrollTop = divider.offsetTop - 24;
      // Not necessarily the bottom: let the pin follow where this landed.
      handleScroll();
      return;
    }
    scrollToBottom();
    // Media heights settle after layout; keep the bottom pinned briefly.
    const frame = requestAnimationFrame(() => scrollToBottom());
    return () => cancelAnimationFrame(frame);
  });

  // New messages: follow when at the bottom (or when we sent one). Arrivals are
  // told apart by id, so a deletion or a lifted filter is never taken for one.
  $effect(() => {
    const previous = arrivals;
    const { state, added } = trackArrivals(previous, messages, filtered);
    arrivals = state;
    untrack(() => {
      if (previous?.filtered && !filtered) {
        // Search or the starred filter was closed: show the latest again. A
        // reveal() that follows (a reply quote clicked in the filtered list)
        // scrolls on from here.
        atBottom = true;
        scrollToBottom();
      } else if (added.length > 0 && (atBottom || added.some((m) => m.direction === "sent"))) {
        void tick().then(() => !revealing && scrollToBottom(true));
      }
    });
  });

  // Stay pinned to the bottom while images load or the composer grows
  // (reply/edit banners, attachment tray, multi-line text).
  $effect(() => {
    if (!scroller) return;
    const content = scroller.firstElementChild;
    const observer = new ResizeObserver(() => {
      if (atBottom && !filtered && !revealing) scrollToBottom();
    });
    observer.observe(scroller);
    if (content) observer.observe(content);
    return () => observer.disconnect();
  });

  export function reveal(id: string) {
    const row = scroller?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);
    if (!row) return false;
    // Hold the bottom pin while the smooth scroll runs. Rows that take their
    // real height on the way, or a list that just grew back from a filter,
    // would otherwise pull the view down again.
    revealing = true;
    clearTimeout(revealTimer);
    revealTimer = setTimeout(() => (revealing = false), duration["extra-long4"]);
    row.scrollIntoView({ block: "center", behavior: smoothScroll() });
    return true;
  }

  onDestroy(() => clearTimeout(revealTimer));
</script>

<div class="list">
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    bind:this={scroller}
    class="scroller"
    onscroll={handleScroll}
    onkeydown={handleKeydown}
    onfocusin={handleFocusIn}
  >
    <div
      class="column"
      role="log"
      aria-label="Messages with {peerAlias}"
      aria-live="polite"
      aria-relevant="additions"
    >
      {#each timeline as item (item.key)}
        {#if item.kind === "date"}
          <div class="day"><span class="type-label-medium">{item.label}</span></div>
        {:else if item.kind === "unread"}
          <div class="unread type-label-medium-emphasized" data-unread>
            <span>{item.count === 1 ? "1 new message" : `${item.count} new messages`}</span>
          </div>
        {:else}
          <MessageBubble
            message={item.message}
            position={item.position}
            replyTarget={app.messages.get(item.message.replyTo)}
            progress={chat.controller.transfers.progress.get(item.message.id)}
            highlighted={highlightId === item.message.id}
            current={currentId === item.message.id}
            {query}
            {peerAlias}
          />
        {/if}
      {/each}
    </div>
  </div>

  {#if !atBottom && !filtered}
    <div class="jump enter-rise">
      <IconButton
        variant="tonal"
        class="shadow-level2"
        title="Jump to latest"
        aria-label={unseen > 0 ? `Jump to latest message, ${unseen} new` : "Jump to latest message"}
        onclick={() => scrollToBottom(true)}
      >
        {#if unseen > 0}
          <Badge value={unseen} max={99}><Icon name="keyboard_arrow_down" /></Badge>
        {:else}
          <Icon name="keyboard_arrow_down" />
        {/if}
      </IconButton>
    </div>
  {/if}
</div>

<style>
  .list {
    position: relative;
    flex: 1;
    display: flex;
    min-block-size: 0;
  }
  .scroller {
    flex: 1;
    overflow-x: hidden;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-gutter: stable;
  }
  /* The conversation is a column of comfortable width, bottom-aligned while
     it is shorter than the window. */
  .column {
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    box-sizing: border-box;
    min-block-size: 100%;
    max-inline-size: var(--app-content-max-width);
    margin-inline: auto;
    padding: var(--md-sys-measurement-space100) var(--md-sys-measurement-space150)
      var(--md-sys-measurement-space100) var(--md-spec-layout-margin-compact);
  }

  .day {
    display: flex;
    justify-content: center;
    margin-block: var(--md-sys-measurement-space200) var(--md-sys-measurement-space50);
  }
  .day span {
    padding: var(--md-sys-measurement-space50) var(--md-sys-measurement-space150);
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-on-surface-variant);
  }

  .unread {
    display: flex;
    align-items: center;
    gap: var(--md-sys-measurement-space150);
    margin-block: var(--md-sys-measurement-space200) var(--md-sys-measurement-space50);
    color: var(--md-sys-color-primary);
  }
  .unread::before,
  .unread::after {
    content: "";
    flex: 1;
    block-size: var(--md-comp-divider-thickness);
    background-color: var(--md-sys-color-outline-variant);
  }

  .jump {
    position: absolute;
    inset-block-end: var(--md-sys-measurement-space150);
    inset-inline-end: var(--md-spec-layout-margin);
    z-index: var(--app-layer-raised);
    display: flex;
  }
</style>
