<!--
  The quick actions beside a message: react, reply, and the full menu. The
  message row makes and shows them while the pointer or the keyboard focus is
  on it, and keeps room for them before (three buttons; see MessageBubble);
  touch screens use long-press instead.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import { QUICK_REACTIONS } from "$lib/chat/emoji";
  import { menu } from "$lib/ui/menu-state.svelte";

  interface Props {
    /** Our current reaction, marked in the picker. */
    myReaction?: string;
    onreact: (emoji: string) => void;
    onreply: () => void;
    /** Open the full message menu from the given button. */
    onmore: (anchor: HTMLElement) => void;
  }

  let { myReaction, onreact, onreply, onmore }: Props = $props();
</script>

<div class="hover-actions" role="group" aria-label="Message actions">
  <IconButton
    size="xsmall"
    title="React"
    aria-haspopup="menu"
    onclick={(event) =>
      menu.openAt(event.currentTarget, [
        { kind: "reactions", reactions: QUICK_REACTIONS, selected: myReaction, onreact },
      ])}
  >
    <Icon name="add_reaction" size={20} />
  </IconButton>
  <IconButton size="xsmall" title="Reply" onclick={onreply}>
    <Icon name="reply" size={20} />
  </IconButton>
  <IconButton
    size="xsmall"
    title="More"
    aria-label="More actions"
    aria-haspopup="menu"
    onclick={(event) => onmore(event.currentTarget)}
  >
    <Icon name="more_vert" size={20} />
  </IconButton>
</div>

<style>
  .hover-actions {
    display: flex;
  }
</style>
