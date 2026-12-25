<!--
  Conversation timeline: date separators, unread divider, grouped bubbles.
  Sticks to the newest message while you're at the bottom; otherwise shows a
  jump-to-latest button with the number of messages that arrived meanwhile.

  A conversation can hold tens of thousands of messages, so only a window of
  it is on the page (render-window.ts): the newest few dozen, or a run from
  the first unread one. Those that fill the view are made first, so that they
  are on screen as soon as possible, and the others a few at a time once these
  are painted.
  Scrolling near the top adds older messages and near the bottom newer ones,
  letting the far end go past a maximum, and the row at the top of the view
  stays where it is on screen meanwhile. Revealing a message, or moving the
  keyboard to one, brings it into the window first.

  For the keyboard the list is one stop: the arrow keys, Home, End, Page Up
  and Page Down move between messages, and Tab walks through the controls of
  the focused message and then leaves the list (roving.ts).
-->
<script lang="ts">
  import { onDestroy, onMount, tick, untrack } from "svelte";
  import { appValues, duration } from "$lib/design/tokens";
  import Badge from "$lib/ui/Badge.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import { focusableWithin } from "$lib/ui/focus";
  import { smoothScroll } from "$lib/ui/motion";
  import MessageBubble from "./message/MessageBubble.svelte";
  import { getChatContext } from "./chat-context";
  import { estimateHeight } from "./message-height";
  import { isRovingKey, rovingStop, rovingTarget, tabDestination } from "./roving";
  import {
    anchorOf,
    edgeToExtend,
    extendDown,
    extendUp,
    firstScreen,
    firstVisible,
    growToward,
    includeIndex,
    latestRange,
    openRange,
    resolveAnchor,
    scrollAfterChange,
    type Range,
    type WindowAnchor,
    type WindowSizes,
  } from "./render-window";
  import { getAppState } from "$lib/state/app-state.svelte";
  import type { MessageEntry } from "$lib/state/model";
  import {
    buildTimeline,
    firstUnreadIndex,
    keepUnchanged,
    trackArrivals,
    type ArrivalState,
    type TimelineItem,
  } from "$lib/chat/timeline";

  const SIZES: WindowSizes = {
    initial: appValues["timeline-window"],
    step: appValues["timeline-window-step"],
    max: appValues["timeline-window-max"],
  };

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
  /**
   * A scroll to the bottom was just asked for, smooth or not. Rows that take
   * their real height as they come into view move the bottom; for a moment,
   * unless the reader takes over, the scroll follows it, filtered list or not.
   */
  let chasing: ReturnType<typeof smoothScroll> | null = null;
  let chaseTimer: ReturnType<typeof setTimeout> | undefined;

  // ── The render window ──
  const ids = $derived(messages.map((m) => m.id));
  const unreadAfter = $derived(filtered ? undefined : app.readMarkers.unreadAfter);
  /** Another search, the starred filter or the whole conversation again: the window starts afresh. */
  const listKey = $derived(filtered ? `filtered:${app.starredOnly}:${query}` : "all");
  /** The first window is the one the conversation opens on; a later list starts at its newest. */
  let opened = false;
  /** The window the list opens with; the first screen of it is made first. */
  let opening: WindowAnchor = { first: null, last: null };
  let anchor = $derived.by(() => {
    void listKey;
    return untrack(() => {
      const unread = opened ? -1 : firstUnreadIndex(messages, unreadAfter);
      opened = true;
      const whole = openRange(ids.length, SIZES, unread);
      opening = anchorOf(ids, whole);
      const heightOf = (index: number) => estimateHeight(messages[index]);
      return anchorOf(ids, firstScreen(whole, unread, window.innerHeight, heightOf));
    });
  });
  const range = $derived(resolveAnchor(ids, anchor, SIZES));
  /** The items last laid out: rows whose item is unchanged are not updated again. */
  let laidOut: TimelineItem[] = [];
  const timeline = $derived.by(() => {
    const items = buildTimeline(messages, { unreadAfter, start: range.start, end: range.end });
    laidOut = keepUnchanged(laidOut, items);
    return laidOut;
  });
  /** The window is changing: no further step until the view has been put back. */
  let moving = false;
  /** The first screen of this list has been painted. */
  let painted = $state(false);
  /** This list has its opening window; until then scrolling adds nothing to it. */
  let complete = false;
  /**
   * The list opened on its unread divider and keeps it in place until it has
   * its opening window: rows that go in, or take their real height, would move
   * it. A reader who scrolls, or anything else that moves the view, ends it.
   */
  let landing = false;
  /** Work that waited for a frame or a tick finds the list gone: it does nothing. */
  let destroyed = false;
  /**
   * Rows the window adds are history, not news: the live region is silent
   * while they go in, so a screen reader does not read them out as arrivals.
   */
  let quiet = $state(false);
  let quietFrame = 0;

  /** The row at the top of the view, and where its top edge is on screen. */
  function rowAtTop(): { element: HTMLElement; top: number } | null {
    if (!scroller) return null;
    const rows = scroller.querySelectorAll<HTMLElement>("[data-message-id]");
    const viewTop = scroller.getBoundingClientRect().top;
    const index = firstVisible(
      rows.length,
      (row) => rows[row].getBoundingClientRect().bottom,
      viewTop,
    );
    return index < 0
      ? null
      : { element: rows[index], top: rows[index].getBoundingClientRect().top };
  }

  function silenceLiveRegion() {
    quiet = true;
    cancelAnimationFrame(quietFrame);
    // Two frames: the rows have been laid out, and seen by assistive technology, by then.
    quietFrame = requestAnimationFrame(() => {
      quietFrame = requestAnimationFrame(() => (quiet = false));
    });
  }

  /**
   * Put another window on the page. The row at the top of the view stays
   * where it is on screen when the new window still has it; resolves with
   * whether it did (a window moved far away has to be jumped to instead).
   */
  async function setWindow(next: Range): Promise<boolean> {
    if (next.start === range.start && next.end === range.end) return true;
    const pinned = rowAtTop();
    moving = true;
    silenceLiveRegion();
    anchor = anchorOf(ids, next);
    await tick();
    moving = false;
    if (destroyed || !scroller || !pinned?.element.isConnected) return false;
    // Where the browser anchors scrolling itself this is already done, and the difference is 0.
    const top = pinned.element.getBoundingClientRect().top;
    if (top !== pinned.top) {
      scroller.scrollTop = scrollAfterChange(scroller.scrollTop, pinned.top, top);
    }
    return true;
  }

  /** Add messages at the end of the window the view is close to, if it leaves any out. */
  function extendNearEdge() {
    if (destroyed || !complete || !scroller || moving || revealing) return;
    const edge = edgeToExtend(scroller, range, ids.length);
    if (!edge) return;
    const step = edge === "up" ? extendUp : extendDown;
    void setWindow(step(range, ids.length, SIZES)).then(handleScroll);
  }

  /** Make message `index` part of the window; resolves with whether the view stayed in place. */
  function bringIntoWindow(index: number): Promise<boolean> {
    return setWindow(includeIndex(range, ids.length, index, SIZES));
  }

  // ── Keyboard: one message at a time is the list's Tab stop ──
  /** The message focus was last on. */
  let stopId = $state<string | null>(null);
  /** Only a message on the page can be the stop. */
  const currentId = $derived(rovingStop(ids.slice(range.start, range.end), stopId));

  function rowOf(target: EventTarget | null): HTMLElement | null {
    return target instanceof HTMLElement ? target.closest<HTMLElement>("[data-message-id]") : null;
  }

  function bubbleOf(id: string): HTMLElement | null {
    return (
      scroller?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"] [data-bubble]`) ??
      null
    );
  }

  export function focusRow(id: string) {
    bubbleOf(id)?.focus({ preventScroll: true });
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
    if (target !== null) void focusMessage(target);
  }

  /** Focus a message, putting it on the page first when the window leaves it out. */
  async function focusMessage(index: number) {
    landing = false;
    const id = ids[index];
    await bringIntoWindow(index);
    bubbleOf(id)?.focus();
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

  /** Put the unread divider at the top of the view, or as near to it as what follows allows. */
  function land(): boolean {
    const divider = scroller?.querySelector<HTMLElement>("[data-unread]");
    if (!scroller || !divider) return false;
    scroller.scrollTop = divider.offsetTop - 24;
    return true;
  }

  function scrollToBottom(smooth = false) {
    if (destroyed || !scroller) return;
    landing = false;
    markSeen();
    const behavior = smooth ? smoothScroll() : "auto";
    chasing = behavior;
    clearTimeout(chaseTimer);
    chaseTimer = setTimeout(() => (chasing = null), duration["extra-long4"]);
    scroller.scrollTo({ top: scroller.scrollHeight, behavior });
  }

  /**
   * Go to the newest message. When the window stops short of it, the newest
   * are put on the page first, and the view jumps unless it could stay.
   */
  async function showLatest(smooth: boolean) {
    const count = ids.length;
    if (range.end < count) {
      if (!(await setWindow(latestRange(count, SIZES)))) smooth = false;
    } else if (range.end - range.start > SIZES.max) {
      // Arrivals grew the window past its maximum: the oldest on the page go.
      await setWindow({ start: count - SIZES.max, end: count });
    } else {
      await tick();
    }
    scrollToBottom(smooth);
  }

  function handleScroll() {
    if (destroyed || !scroller) return;
    const { scrollTop, scrollHeight, clientHeight } = scroller;
    // The bottom of the page is the bottom of the conversation only when the window reaches the newest.
    atBottom = range.end === ids.length && scrollHeight - scrollTop - clientHeight < 80;
    if (atBottom) markSeen();
    extendNearEdge();
  }

  // A conversation was opened (the list is created anew for each one): land on
  // the unread divider, or on the newest message.
  onMount(() => {
    markSeen();
    landing = land();
    if (landing) {
      // Not necessarily the bottom: let the pin follow where this landed.
      handleScroll();
      return;
    }
    scrollToBottom();
    // Media heights settle after layout; keep the bottom pinned briefly.
    const frame = requestAnimationFrame(() => scrollToBottom());
    return () => cancelAnimationFrame(frame);
  });

  // Each list starts with one screen of it. The rest of its window goes in
  // after the first frame, which would otherwise wait for it, and in steps that
  // leave room for what the reader does meanwhile.
  $effect(() => {
    void listKey;
    painted = false;
    complete = false;
    let stopped = false;
    let task: ReturnType<typeof setTimeout> | undefined;
    const grow = () => {
      painted = true;
      const next = growToward(range, resolveAnchor(ids, opening, SIZES), SIZES.step / 2);
      if (next === range || moving || revealing) {
        complete = true;
        landing = false;
        handleScroll();
      } else {
        void setWindow(next).then(() => {
          if (stopped) return;
          if (landing) land();
          task = setTimeout(grow);
        });
      }
    };
    const frame = requestAnimationFrame(() => (task = setTimeout(grow)));
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      clearTimeout(task);
    };
  });

  // Whatever changed what is on the page (an arrival, a deletion, a window
  // shorter than the view), there may be room for more at an end in view.
  $effect(() => {
    void timeline;
    void tick().then(extendNearEdge);
  });

  // Another search, or the starred filter: its window starts at the newest
  // match, and so does the view.
  let shownList = untrack(() => listKey);
  $effect(() => {
    if (listKey === shownList) return;
    shownList = listKey;
    if (filtered) untrack(() => scrollToBottom());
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
      } else if (
        added.length > 0 &&
        !revealing &&
        (atBottom || added.some((m) => m.direction === "sent"))
      ) {
        void showLatest(true);
      }
    });
  });

  // Stay pinned to the bottom while images load or the composer grows
  // (reply/edit banners, attachment tray, multi-line text).
  $effect(() => {
    if (!scroller) return;
    const content = scroller.firstElementChild;
    const observer = new ResizeObserver(() => {
      if (revealing) return;
      if (landing) land();
      else if (chasing) scrollToBottom(chasing === "smooth");
      else if (atBottom && !filtered) scrollToBottom();
    });
    observer.observe(scroller);
    if (content) observer.observe(content);
    return () => observer.disconnect();
  });

  /**
   * Scroll to a message and centre it, putting it on the page first when the
   * window leaves it out. False when the list does not have it.
   */
  export function reveal(id: string) {
    const index = ids.indexOf(id);
    if (index < 0) return false;
    // Hold the bottom pin, and the window, while the scroll runs. Rows that
    // take their real height on the way, or a list that just grew back from a
    // filter, would otherwise pull the view down again.
    revealing = true;
    landing = false;
    chasing = null;
    clearTimeout(revealTimer);
    void bringIntoWindow(index).then((stayed) => {
      if (destroyed) return;
      const row = scroller?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);
      // A window that moved far away has nothing to scroll through: jump.
      row?.scrollIntoView({ block: "center", behavior: stayed ? smoothScroll() : "auto" });
      clearTimeout(revealTimer);
      revealTimer = setTimeout(() => {
        revealing = false;
        handleScroll();
      }, duration["extra-long4"]);
    });
    return true;
  }

  /** The reader scrolls or touches: the view follows nothing but them. */
  function takeOver() {
    landing = false;
    chasing = null;
  }

  onDestroy(() => {
    destroyed = true;
    clearTimeout(revealTimer);
    clearTimeout(chaseTimer);
    cancelAnimationFrame(quietFrame);
  });
</script>

<div class="list">
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    bind:this={scroller}
    class="scroller"
    onscroll={handleScroll}
    onwheel={takeOver}
    ontouchstart={takeOver}
    onpointerdown={takeOver}
    onkeydown={handleKeydown}
    onfocusin={handleFocusIn}
  >
    <div
      class="column"
      class:column-new={!painted}
      role="log"
      aria-label="Messages with {peerAlias}"
      aria-live={quiet ? "off" : "polite"}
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
        onclick={() => void showLatest(true)}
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
  /* A row off screen counts as one line until it has been on screen. The first
     screen is placed before that, by the real height of its rows. */
  .column-new :global([data-message-id]) {
    content-visibility: visible;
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
