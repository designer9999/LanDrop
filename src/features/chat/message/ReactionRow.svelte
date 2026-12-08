<!-- The reactions on a message: the peer's, then ours. Clicking ours removes it. -->
<script lang="ts">
  import type { MessageReactions } from "$lib/state/model";

  interface Props {
    reactions: MessageReactions;
    /** Under one of our own messages (aligned to the other side). */
    mine: boolean;
    peerAlias: string;
    onreact: (emoji: string) => void;
  }

  let { reactions, mine, peerAlias, onreact }: Props = $props();

  const shown = $derived([reactions.theirs, reactions.mine].filter((r): r is string => !!r));
</script>

{#if shown.length > 0}
  <div class="reactions" class:reactions-mine={mine}>
    {#each shown as emoji, index (index)}
      <button
        class="reaction"
        class:reaction-mine={emoji === reactions.mine && index === shown.length - 1}
        onclick={() => onreact(emoji)}
        title={index === shown.length - 1 && reactions.mine
          ? "Your reaction — click to remove"
          : `${peerAlias} reacted`}
      >
        {emoji}
      </button>
    {/each}
  </div>
{/if}

<style>
  .reactions {
    display: flex;
    gap: 2px;
    margin-top: -6px;
    margin-left: 10px;
    z-index: 1;
  }
  .reactions-mine {
    margin-left: 0;
    margin-right: 10px;
  }
  .reaction {
    height: 26px;
    min-width: 30px;
    padding: 0 6px;
    border-radius: 13px;
    border: 2px solid var(--md-sys-color-surface);
    background: var(--md-sys-color-surface-container-highest);
    font-size: 14px;
    line-height: 1;
    cursor: pointer;
    transition: transform var(--md-spring-fast-spatial-dur) var(--md-spring-fast-spatial);
    animation: pop var(--md-spring-fast-spatial-dur) var(--md-spring-fast-spatial);
  }
  .reaction:hover {
    transform: scale(1.12);
  }
  .reaction-mine {
    background: var(--md-sys-color-secondary-container);
  }
  @keyframes pop {
    from {
      transform: scale(0.4);
    }
  }
</style>
