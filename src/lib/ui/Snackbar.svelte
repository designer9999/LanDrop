<!--
  Material 3 snackbar (Components/Snackbar.txt, token set "Snackbars").

  Inverse surface, extra-small corners, level 3; 48dp for one line of
  body-medium and 68dp for two; an optional text action in inverse-primary and
  an optional close button. Placed at the bottom centre of the window, above
  every other layer.

  A message without an action leaves after 4 seconds, counted again for each
  new message (`seq` changes with every message, so a repeat of the same text
  counts as new). A message with an action stays until it is acted on or
  dismissed, as the page requires. The live region is in the document before
  any message arrives, so each one is announced, politely and without moving
  focus.
-->
<script lang="ts">
  import { untrack } from "svelte";
  import { duration, snackbarAutoDismissMs, transitionPairs } from "../design/tokens";
  import Icon from "./Icon.svelte";
  import { portal } from "./portal";

  interface Props {
    message?: string;
    visible?: boolean;
    /** Changes with every message shown, so a repeat of the same text counts as new. */
    seq?: number;
    /** Label of the single action. A snackbar with an action does not leave by itself. */
    actionLabel?: string;
    onaction?: () => void;
    /** Show a close button. */
    closable?: boolean;
    /**
     * Milliseconds on screen, or null to stay until dismissed. Default: 4 s
     * without an action, null with one.
     */
    timeout?: number | null;
    /** After the snackbar left by itself, by its close button or by Escape. */
    ondismiss?: () => void;
  }

  let {
    message = "",
    visible = $bindable(false),
    seq = 0,
    actionLabel,
    onaction,
    closable = false,
    timeout,
    ondismiss,
  }: Props = $props();

  const EXIT_MS = duration[transitionPairs["emphasized-accelerate"].duration];

  /** What is rendered: the bar outlives `visible` by its exit. */
  let phase = $state<"hidden" | "shown" | "leaving">("hidden");
  const interactive = $derived(!!actionLabel || closable);

  function dismiss() {
    visible = false;
    ondismiss?.();
  }

  $effect(() => {
    if (!visible) return;
    // Each message gets its full time: a second one must not inherit what is
    // left of the first one's timer.
    void message;
    void seq;
    const ms = timeout === undefined ? (actionLabel ? null : snackbarAutoDismissMs) : timeout;
    if (ms === null) return;
    const timer = setTimeout(dismiss, ms);
    return () => clearTimeout(timer);
  });

  // Only `visible` is a dependency: the phase changes during the exit this
  // effect has started.
  $effect(() => {
    const wanted = visible;
    return untrack(() => {
      if (wanted) {
        phase = "shown";
        return;
      }
      if (phase !== "shown") return;
      phase = "leaving";
      const timer = setTimeout(() => (phase = "hidden"), EXIT_MS);
      return () => clearTimeout(timer);
    });
  });

  function handleKeydown(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    dismiss();
  }
</script>

<!-- This element stays here; the live region moves to <body>. -->
<div hidden>
  <div class="snackbar-layer" data-floating-layer role="status" aria-live="polite" {@attach portal}>
    {#if phase !== "hidden"}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="snackbar"
        class:snackbar-leaving={phase === "leaving"}
        class:snackbar-interactive={interactive}
        onkeydown={handleKeydown}
      >
        <span class="snackbar-text">{message}</span>
        {#if actionLabel}
          <button
            type="button"
            class="snackbar-action state-layer"
            onclick={() => {
              visible = false;
              onaction?.();
            }}
          >
            {actionLabel}
          </button>
        {/if}
        {#if closable}
          <button
            type="button"
            class="snackbar-close state-layer"
            aria-label="Dismiss"
            onclick={dismiss}
          >
            <Icon name="close" />
          </button>
        {/if}
      </div>
    {/if}
  </div>
</div>

<style>
  .snackbar-layer {
    position: fixed;
    inset-inline: 0;
    inset-block-end: var(--app-snackbar-bottom-inset);
    z-index: var(--app-layer-snackbar);
    display: flex;
    justify-content: center;
    padding-inline: var(--md-spec-layout-margin-compact);
    pointer-events: none;
  }
  .snackbar {
    /* One line of supporting text centred in the single-line height; a
       second line brings the container to the two-line height. */
    --_text-margin: calc(
      (
          var(--md-comp-snackbar-with-single-line-container-height) -
            var(--md-sys-typescale-body-medium-line-height)
        ) /
        2
    );
    display: flex;
    align-items: center;
    gap: var(--md-sys-measurement-space100);
    box-sizing: border-box;
    min-block-size: var(--md-comp-snackbar-with-single-line-container-height);
    max-inline-size: min(var(--app-snackbar-max-width), 100%);
    padding-inline: var(--app-snackbar-padding);
    border-radius: var(--md-comp-snackbar-container-shape);
    background-color: var(--md-sys-color-inverse-surface);
    color: var(--md-sys-color-inverse-on-surface);
    box-shadow: var(--app-shadow-level3);
    animation:
      snackbar-rise var(--app-motion-emphasized-decelerate) both,
      snackbar-fade-in var(--app-motion-enter-fade) both;
  }
  /* Without a button the bar lets clicks through to what is under it. */
  .snackbar-interactive {
    padding-inline-end: var(--md-sys-measurement-space100);
    pointer-events: auto;
  }
  .snackbar-leaving {
    animation: snackbar-fade-out var(--app-motion-emphasized-accelerate) both;
  }
  .snackbar-text {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    min-inline-size: 0;
    /* A margin, not padding: a clamped third line would show through padding. */
    margin-block: var(--_text-margin);
    font: var(--md-sys-typescale-body-medium);
    letter-spacing: var(--md-sys-typescale-body-medium-tracking);
  }

  .snackbar-action,
  .snackbar-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    box-sizing: border-box;
    block-size: var(--md-comp-button-small-container-height);
    border: 0;
    border-radius: var(--md-sys-shape-corner-full);
    background-color: transparent;
    cursor: pointer;
  }
  .snackbar-action {
    padding-inline: var(--md-comp-button-xsmall-leading-space);
    color: var(--md-sys-color-inverse-primary);
    font: var(--md-sys-typescale-label-large);
    letter-spacing: var(--md-sys-typescale-label-large-tracking);
  }
  .snackbar-close {
    inline-size: var(--md-comp-button-small-container-height);
    padding: 0;
    color: var(--md-sys-color-inverse-on-surface);
  }
  .snackbar-close :global(.material-symbols-rounded) {
    width: var(--md-comp-snackbar-icon-size);
    height: var(--md-comp-snackbar-icon-size);
    font-size: var(--md-comp-snackbar-icon-size);
  }
  /* On the inverse surface the focus indicator takes the inverse accent. */
  .snackbar-action:focus-visible,
  .snackbar-close:focus-visible {
    outline-color: var(--md-sys-color-inverse-primary);
  }

  @keyframes snackbar-rise {
    from {
      translate: 0 var(--app-distance-enter-small);
    }
  }
  @keyframes snackbar-fade-in {
    from {
      opacity: 0;
    }
  }
  @keyframes snackbar-fade-out {
    to {
      opacity: 0;
    }
  }
</style>
