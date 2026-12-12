<!--
  The quoted message above a reply. Pressing it scrolls to the original when it
  is still in the conversation; otherwise the saved preview is all there is.
  A block set into the bubble, in a tint of the bubble's own content colour.
-->
<script lang="ts">
  import { quotedText } from "$lib/chat/message-reducers";
  import type { MessageEntry } from "$lib/state/model";

  interface Props {
    /** The quoted message, while this conversation still has it. */
    target?: MessageEntry;
    /** Short text of the quoted message, kept with the reply. */
    preview?: string;
    peerAlias: string;
    onreveal: () => void;
  }

  let { target, preview, peerAlias, onreveal }: Props = $props();

  const author = $derived(target ? (target.direction === "sent" ? "You" : peerAlias) : "Reply");
  const text = $derived(quotedText(target, preview) || "Original message isn't available");
</script>

<button
  type="button"
  class="quote flex flex-col w-full py-1.5 px-3 rounded-small text-start cursor-pointer disabled:cursor-default inset-tint state-layer focus-ring-inner"
  disabled={!target}
  aria-label="Reply to {author}: {text}. Go to that message"
  onclick={onreveal}
>
  <span class="type-label-large">{author}</span>
  <span class="line-clamp-2 type-body-medium">{text}</span>
</button>

<style>
  .quote {
    min-inline-size: min(var(--app-file-row-min-width), 100%);
    /* The mark of a quotation: a bar on the leading edge. */
    border-inline-start: var(--md-sys-state-focus-indicator-thickness) solid
      var(--bubble-accent, currentColor);
  }
</style>
