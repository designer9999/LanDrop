<!--
  The reactions on a message, under the bubble on its own line so that they
  never cover the text or the time: the peer's, then ours. Pressing ours takes
  it back; pressing the peer's gives the same one.
-->
<script lang="ts">
  import type { MessageReactions } from "$lib/state/model";
  import Emoji from "$lib/ui/Emoji.svelte";
  import { tooltip } from "$lib/ui/tooltip-state.svelte";

  interface Props {
    reactions: MessageReactions;
    peerAlias: string;
    onreact: (emoji: string) => void;
  }

  let { reactions, peerAlias, onreact }: Props = $props();
  const sides = ["theirs", "mine"] as const;
  // Remount only the drawing. Keyboard focus stays on the same button.
  let replay = $state({ theirs: 0, mine: 0 });
</script>

{#if reactions.theirs || reactions.mine}
  <div class="reactions" role="group" aria-label="Reactions">
    {#each sides as side (side)}
      {@const emoji = reactions[side]}
      {@const mine = side === "mine"}
      {#if emoji}
        <button
          type="button"
          class="reaction state-layer touch-target enter-rise"
          class:reaction-mine={mine}
          aria-pressed={mine || undefined}
          aria-label={mine
            ? `Your reaction ${emoji}. Remove it`
            : `${peerAlias} reacted ${emoji}. React the same`}
          onpointerenter={(event) => {
            if (event.pointerType === "mouse") replay[side]++;
          }}
          onfocus={(event) => {
            if (event.currentTarget.matches(":focus-visible")) replay[side]++;
          }}
          onclick={() => onreact(emoji)}
          {@attach tooltip(mine ? "Your reaction · press to remove" : `${peerAlias} reacted`)}
        >
          {#key emoji + replay[side]}<Emoji {emoji} play />{/key}
        </button>
      {/if}
    {/each}
  </div>
{/if}

<style>
  .reactions {
    display: flex;
    gap: var(--md-sys-measurement-space100);
    padding-inline: var(--md-sys-measurement-space50);
  }
  .reaction {
    --state-layer-color: var(--md-sys-color-on-surface);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    inline-size: var(--md-comp-button-small-container-height);
    block-size: var(--md-comp-button-xsmall-container-height);
    padding: 0;
    border: var(--md-comp-divider-thickness) solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--md-sys-color-surface);
    color: var(--md-sys-color-on-surface);
    font-size: var(--md-comp-icon-button-xsmall-icon-size);
    line-height: 1;
    cursor: pointer;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
  }
  /* Ours is filled; the peer's is outlined. */
  .reaction-mine {
    border-color: transparent;
    background-color: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }
</style>
