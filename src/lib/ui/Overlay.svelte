<!--
  A modal layer: the one implementation of scrim, stacking, focus trap,
  Escape, focus restore and enter/exit motion, used by dialogs, drawers,
  sheets, viewers and previews.

  While it is open everything else in the document is inert, except menus,
  snackbars and tooltips. The layer is moved to the end of <body>, so it is
  never clipped or trapped by the component that declares it, and layers stack
  in the order they opened. It carries `data-modal-layer`, which global
  shortcuts check before acting.

  Motion (Styles/Motion/Transitions.txt, "Enter and exit"): a centred surface
  expands downward, a sheet slides from its edge, a full-window one fades. It
  starts almost open, so that what it shows can be read from the first frame,
  and leaves in 100ms (`enter-layer` and `exit-layer` in tokens.ts). A
  full-window surface is a page like any other and is out of sight at once: what
  it hid is what the person wants to see. With reduced motion every placement
  only fades.

  Closing: `close()` (Escape, the scrim, or the children calling it) plays the
  exit, then sets `open` to false and calls `onclose`. When the owner sets
  `open` to false itself the exit also plays, but `onclose` is not called.
  `leave()` is a close without the exit, for a choice that opens a page behind
  the layer: the page is what the person asked for, and an exit would cover it.
  However it goes, the layer stays for LEAVING_MS, inert and in the end out of
  sight. What comes right after the click that closed it, such as the second
  half of a double click or another Escape, is still the layer's, and does
  nothing; the page behind would otherwise act on it.
-->
<script lang="ts">
  import { tick, untrack, type Snippet } from "svelte";
  import { duration } from "../design/tokens";
  import { focusableWithin, trappedTabTarget } from "./focus";
  import { menu } from "./menu-state.svelte";
  import { isTopLayer, pushLayer } from "./overlay-stack";
  import { portal } from "./portal";

  interface Props {
    open: boolean;
    /**
     * center: a dialog. start / end: a sheet or drawer on that edge.
     * fullscreen: the surface is the whole window and draws its own background.
     */
    placement?: "center" | "start" | "end" | "fullscreen";
    /** Escape and a click on the scrim close the layer. */
    dismissible?: boolean;
    /** Draw the scrim behind the surface. */
    scrim?: boolean;
    role?: "dialog" | "alertdialog";
    "aria-label"?: string;
    "aria-labelledby"?: string;
    "aria-describedby"?: string;
    /** Classes for the surface: its colour, shape, elevation and size. */
    class?: string;
    /**
     * Where focus goes on opening, as a selector within the surface (the
     * current item of a list). Default: an element marked data-autofocus.
     * Without a match it goes to the first focusable element.
     */
    initialFocus?: string;
    /** Return false to keep a dirty editor open until its owner confirms dismissal. */
    beforeClose?: () => boolean;
    /** After a dismissal has finished. Not called when the owner closes the layer. */
    onclose?: () => void;
    /** Key presses inside the surface. */
    onkeydown?: (event: KeyboardEvent) => void;
    /** `close` dismisses the layer, `leave` without an exit; `closing` is true while it leaves. */
    children: Snippet<[{ close: () => void; leave: () => void; closing: boolean }]>;
  }

  let {
    open = $bindable(false),
    placement = "center",
    dismissible = true,
    scrim = true,
    role = "dialog",
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledby,
    "aria-describedby": ariaDescribedby,
    class: className = "",
    initialFocus = "[data-autofocus]",
    beforeClose,
    onclose,
    onkeydown,
    children,
  }: Props = $props();

  /** From the click that closes a layer until it is gone. Its exit takes the first 100ms of that. */
  const LEAVING_MS = duration.medium2;

  let phase = $state<"closed" | "open" | "closing">("closed");
  /** It leaves without an exit: nothing of it is to be seen any more. */
  let hidden = $state(false);
  let layer: HTMLDivElement | undefined = $state();
  let surface: HTMLDivElement | undefined = $state();
  /** Whether the exit in flight was asked for from inside (a dismissal). */
  let dismissed = false;
  let exitTimer: ReturnType<typeof setTimeout> | undefined;

  function beginExit(byDismissal: boolean, atOnce = placement === "fullscreen") {
    if (phase !== "open") return;
    dismissed = byDismissal;
    phase = "closing";
    hidden = atOnce;
    clearTimeout(exitTimer);
    exitTimer = setTimeout(finishExit, LEAVING_MS);
  }

  function finishExit() {
    phase = "closed";
    hidden = false;
    if (dismissed) {
      dismissed = false;
      open = false;
      onclose?.();
    }
  }

  function close() {
    if (dismissible && beforeClose?.() !== false) beginExit(true);
  }

  function leave() {
    beginExit(true, true);
  }

  // Follow the owner: mount when `open` turns true, leave when it turns false.
  // Only `open` is a dependency: the phase changes during an exit that this
  // effect must not interrupt.
  $effect(() => {
    const wanted = open;
    untrack(() => {
      if (wanted) {
        if (phase === "closed") {
          phase = "open";
        } else if (phase === "closing" && !dismissed) {
          // Reopened by the owner while it was leaving: it stays.
          clearTimeout(exitTimer);
          phase = "open";
          hidden = false;
        }
      } else if (phase === "open") {
        beginExit(false);
      } else if (phase === "closing") {
        // The owner closed it during a dismissal: the owner has its answer.
        dismissed = false;
      }
    });
  });

  // Focus moves in when the layer mounts and back when it is gone.
  $effect(() => {
    if (!surface || !layer) return;
    const node = surface;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const pop = pushLayer(layer);
    void tick().then(() => {
      if (!node.isConnected || node.contains(document.activeElement)) return;
      const preferred = node.querySelector<HTMLElement>(initialFocus);
      (preferred ?? focusableWithin(node)[0] ?? node).focus();
    });
    return () => {
      pop();
      clearTimeout(exitTimer);
      // After this flush, when the rest of the document is no longer inert.
      queueMicrotask(() => {
        if (previous?.isConnected) previous.focus();
      });
    };
  });

  function handleWindowKeydown(event: KeyboardEvent) {
    if (!layer || !surface || !isTopLayer(layer)) return;
    // An open menu belongs to this layer and takes the key first.
    if (menu.current || event.defaultPrevented) return;
    if (event.key === "Escape") {
      if (!dismissible) return;
      event.preventDefault();
      close();
    } else if (event.key === "Tab") {
      const focusable = focusableWithin(surface);
      if (focusable.length === 0) {
        event.preventDefault();
        surface.focus();
        return;
      }
      const current = focusable.indexOf(document.activeElement as HTMLElement);
      const target = trappedTabTarget(focusable.length, current, event.shiftKey);
      if (target === null) return;
      event.preventDefault();
      focusable[target].focus();
    }
  }
</script>

<svelte:window onkeydown={handleWindowKeydown} />

{#if phase !== "closed"}
  <!-- This element stays where the layer was declared; the layer itself moves to <body>. -->
  <div hidden>
    <div
      bind:this={layer}
      class={[
        "overlay",
        `overlay-${placement}`,
        phase === "closing" && "overlay-closing",
        hidden && "overlay-hidden",
        placement === "center" &&
          "p-(--md-spec-layout-margin-compact) medium:p-(--md-spec-layout-margin)",
      ]}
      data-modal-layer
      {@attach portal}
    >
      {#if scrim}
        <div
          class="overlay-scrim scrim"
          role="presentation"
          onclick={() => dismissible && close()}
        ></div>
      {/if}
      <div
        bind:this={surface}
        class="overlay-surface {className}"
        {role}
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledby}
        aria-describedby={ariaDescribedby}
        tabindex="-1"
        inert={phase === "closing"}
        {onkeydown}
      >
        {@render children({ close, leave, closing: phase === "closing" })}
      </div>
    </div>
  </div>
{/if}

<style>
  .overlay {
    position: fixed;
    inset: 0;
    z-index: var(--app-layer-overlay);
    display: flex;
  }
  /* Out of sight, and still in the way of a click. */
  .overlay-hidden {
    opacity: 0;
  }
  /* Its padding is the window margin of the size class, set in the markup. */
  .overlay-center {
    align-items: center;
    justify-content: center;
  }
  .overlay-start {
    justify-content: flex-start;
  }
  .overlay-end {
    justify-content: flex-end;
  }

  .overlay-scrim {
    position: absolute;
    inset: 0;
    animation: overlay-fade-in var(--app-motion-spring-default-effects) both;
  }
  .overlay-closing .overlay-scrim {
    animation: overlay-fade-out var(--app-motion-exit-layer) both;
  }

  .overlay-surface {
    position: relative;
    box-sizing: border-box;
    /* The layer itself takes focus when nothing inside can; that needs no ring. */
    outline: none;
  }
  /* The surface's size, in the components layer so that the classes a caller
     passes (Tailwind utilities, or its own rules) take precedence. */
  @layer components {
    .overlay-surface {
      max-block-size: 100%;
      max-inline-size: 100%;
    }
    .overlay-fullscreen .overlay-surface {
      inline-size: 100%;
      block-size: 100%;
    }
    .overlay-start .overlay-surface,
    .overlay-end .overlay-surface {
      block-size: 100%;
    }
  }

  /* Centred surface: expands downward. */
  .overlay-center .overlay-surface {
    animation: overlay-expand-down var(--app-motion-enter-layer) both;
  }
  .overlay-center.overlay-closing .overlay-surface {
    animation: overlay-fade-out var(--app-motion-exit-layer) both;
  }

  /* Sheets slide in from their edge and back out to it. */
  .overlay-start .overlay-surface {
    animation: overlay-slide-from-start var(--app-motion-enter-layer) both;
  }
  .overlay-start.overlay-closing .overlay-surface {
    animation: overlay-slide-to-start var(--app-motion-exit-layer) both;
  }
  .overlay-end .overlay-surface {
    animation: overlay-slide-from-end var(--app-motion-enter-layer) both;
  }
  .overlay-end.overlay-closing .overlay-surface {
    animation: overlay-slide-to-end var(--app-motion-exit-layer) both;
  }

  /* A full-window surface fades: nothing of it starts off screen. */
  .overlay-fullscreen .overlay-surface {
    animation: overlay-fade-in var(--app-motion-enter-layer) both;
  }

  @keyframes overlay-fade-in {
    from {
      opacity: 0;
    }
  }
  @keyframes overlay-fade-out {
    to {
      opacity: 0;
    }
  }
  /* The clip leaves room on the other three sides for the surface's shadow. */
  @keyframes overlay-expand-down {
    from {
      clip-path: inset(
        calc(-1 * var(--app-overlay-shadow-clearance))
          calc(-1 * var(--app-overlay-shadow-clearance)) 100%
          calc(-1 * var(--app-overlay-shadow-clearance))
      );
      translate: 0 calc(-1 * var(--app-distance-enter-medium));
    }
    to {
      clip-path: inset(calc(-1 * var(--app-overlay-shadow-clearance)));
      translate: 0 0;
    }
  }
  @keyframes overlay-slide-from-start {
    from {
      translate: -100% 0;
    }
  }
  @keyframes overlay-slide-to-start {
    to {
      translate: -100% 0;
    }
  }
  @keyframes overlay-slide-from-end {
    from {
      translate: 100% 0;
    }
  }
  @keyframes overlay-slide-to-end {
    to {
      translate: 100% 0;
    }
  }

  /* Reduced motion: no sliding or expanding, only the fade. */
  @media (prefers-reduced-motion: reduce) {
    .overlay .overlay-surface {
      animation: overlay-fade-in var(--app-motion-enter-layer) both;
    }
    .overlay.overlay-closing .overlay-surface {
      animation: overlay-fade-out var(--app-motion-exit-layer) both;
    }
  }
</style>
