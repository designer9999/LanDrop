<!--
  The quoted message above a reply. Clicking it scrolls to the original when it
  is still in the conversation; otherwise the saved preview is all there is.
  The modifier selectors below look at classes set on the bubble (MessageBubble).
-->
<script lang="ts">
  import { messagePreview } from "$lib/chat/message-reducers";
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
</script>

<button class="quote" onclick={onreveal} disabled={!target}>
  <span class="quote-author">
    {target ? (target.direction === "sent" ? "You" : peerAlias) : "Reply"}
  </span>
  <span class="quote-text">
    {target ? messagePreview(target) : preview || "Original message isn't available"}
  </span>
</button>

<style>
  .quote {
    display: flex;
    flex-direction: column;
    gap: 1px;
    width: 100%;
    margin: 0 0 6px;
    padding: 4px 10px;
    border: none;
    border-left: 3px solid var(--md-sys-color-tertiary);
    border-radius: 8px;
    background: color-mix(in srgb, currentColor 7%, transparent);
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    min-width: 160px;
  }
  :global(.bubble-media) .quote {
    margin: 6px 6px 6px;
    width: calc(100% - 12px);
  }
  .quote:disabled {
    cursor: default;
  }
  .quote-author {
    font-size: 12px;
    font-weight: 600;
    color: var(--md-sys-color-tertiary);
  }
  :global(.bubble-mine) .quote-author {
    color: inherit;
  }
  .quote-text {
    font-size: 13px;
    opacity: 0.85;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
</style>
