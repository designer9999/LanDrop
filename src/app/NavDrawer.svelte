<!--
  The conversation list as a drawer over the chat, for windows too narrow to
  give it a pane. Choosing a conversation, or clicking outside, closes it.
-->
<script lang="ts">
  import ConversationList from "../features/conversations/ConversationList.svelte";

  interface Props {
    onclose: () => void;
  }

  let { onclose }: Props = $props();
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="scrim" data-modal-layer onclick={onclose}></div>
<aside class="drawer" aria-label="Conversations">
  <ConversationList onselect={onclose} />
</aside>

<style>
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 200;
    background: color-mix(in srgb, var(--md-sys-color-scrim) 40%, transparent);
    animation: fade-in 150ms ease-out;
  }
  .drawer {
    position: fixed;
    top: 0;
    bottom: 0;
    left: 0;
    z-index: 201;
    width: min(340px, 86vw);
    background: var(--md-sys-color-surface-container-low);
    border-radius: 0 28px 28px 0;
    box-shadow: var(--shadow-level3);
    animation: drawer-in var(--md-spring-default-spatial-dur) var(--md-spring-default-spatial);
    overflow: hidden;
  }
  @keyframes drawer-in {
    from {
      transform: translateX(-100%);
    }
  }
  @keyframes fade-in {
    from {
      opacity: 0;
    }
  }
</style>
