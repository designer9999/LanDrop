<!--
  The quick actions that appear beside a message under the pointer or keyboard
  focus: react, reply, and the full menu. Touch devices use long-press instead.
  The reveal selectors below look at the message row (MessageBubble).
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import { QUICK_REACTIONS } from "$lib/state/model";
  import { menu } from "$lib/ui/menu-state.svelte";

  interface Props {
    /** Beside one of our own messages (on the other side of the bubble). */
    mine: boolean;
    /** Our current reaction, marked in the picker. */
    myReaction?: string;
    onreact: (emoji: string) => void;
    onreply: () => void;
    /** Open the full message menu from the given button. */
    onmore: (anchor: HTMLElement) => void;
  }

  let { mine, myReaction, onreact, onreply, onmore }: Props = $props();
</script>

<div class="hover-actions" class:hover-actions-mine={mine}>
  <button
    title="React"
    aria-label="React"
    onclick={(event) =>
      menu.openAt(event.currentTarget, [
        { reactions: QUICK_REACTIONS, selected: myReaction, onreact },
      ])}
  >
    <Icon name="add_reaction" size={18} />
  </button>
  <button title="Reply" aria-label="Reply" onclick={onreply}>
    <Icon name="reply" size={18} />
  </button>
  <button title="More" aria-label="More actions" onclick={(event) => onmore(event.currentTarget)}>
    <Icon name="more_vert" size={18} />
  </button>
</div>

<style>
  .hover-actions {
    display: flex;
    gap: 0;
    padding: 2px;
    border-radius: 18px;
    background: var(--md-sys-color-surface-container);
    box-shadow: var(--shadow-level1);
    opacity: 0;
    transform: scale(0.9);
    pointer-events: none;
    transition:
      opacity 120ms ease-out,
      transform var(--md-spring-fast-spatial-dur) var(--md-spring-fast-spatial);
  }
  :global(.row:hover) .hover-actions,
  :global(.row:focus-within) .hover-actions {
    opacity: 1;
    transform: none;
    pointer-events: auto;
  }
  .hover-actions button {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    border: none;
    border-radius: 15px;
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
    cursor: pointer;
  }
  .hover-actions button:hover {
    background: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
    color: var(--md-sys-color-on-surface);
  }
  @media (hover: none) {
    .hover-actions {
      display: none;
    }
  }
</style>
