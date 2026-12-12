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
</script>

{#if reactions.theirs || reactions.mine}
  <div class="reactions" role="group" aria-label="Reactions">
    {#if reactions.theirs}
      {@const emoji = reactions.theirs}
      <button
        type="button"
        class="reaction state-layer touch-target enter-rise"
        aria-label="{peerAlias} reacted {emoji}. React the same"
        onclick={() => onreact(emoji)}
        {@attach tooltip(`${peerAlias} reacted`)}
      >
        {#key emoji}<Emoji {emoji} play />{/key}
      </button>
    {/if}
    {#if reactions.mine}
      {@const emoji = reactions.mine}
      <button
        type="button"
        class="reaction reaction-mine state-layer touch-target enter-rise"
        aria-pressed="true"
        aria-label="Your reaction {emoji}. Remove it"
        onclick={() => onreact(emoji)}
        {@attach tooltip("Your reaction · press to remove")}
      >
        {#key emoji}<Emoji {emoji} play />{/key}
      </button>
    {/if}
  </div>
{/if}

<style>
  .reactions {
    display: flex;
    gap: var(--md-sys-measurement-space50);
    padding-inline: var(--md-sys-measurement-space50);
  }
  .reaction {
    --state-layer-color: var(--md-sys-color-on-surface);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    min-inline-size: var(--md-comp-button-small-container-height);
    block-size: var(--md-comp-button-xsmall-container-height);
    padding: 0 var(--md-sys-measurement-space100);
    border: var(--md-comp-divider-thickness) solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--md-sys-color-surface);
    color: var(--md-sys-color-on-surface);
    font: var(--md-sys-typescale-title-medium);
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
