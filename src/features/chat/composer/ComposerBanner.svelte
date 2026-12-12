<!--
  What the composer is doing besides writing a new message: replying to one,
  or editing one. The top of the composer's own container.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import { IS_MOBILE } from "$lib/platform/platform";
  import { messagePreview } from "$lib/chat/message-reducers";
  import type { MessageEntry } from "$lib/state/model";

  interface Props {
    /** The message being edited; takes precedence over a reply. */
    editing: MessageEntry | null;
    replying: MessageEntry | null;
    peerAlias: string;
    oncancel: () => void;
  }

  let { editing, replying, peerAlias, oncancel }: Props = $props();

  const cancel = $derived(editing ? "Cancel edit" : "Cancel reply");
  const title = $derived(
    editing
      ? "Editing your message"
      : `Replying to ${replying?.direction === "sent" ? "yourself" : peerAlias}`,
  );
</script>

<div class="flex items-center gap-3 ps-4 pe-1 enter-rise" role="status">
  <span class="inline-flex text-primary"><Icon name={editing ? "edit" : "reply"} /></span>
  <div class="flex flex-col flex-1 min-w-0">
    <span class="text-primary type-label-large">{title}</span>
    <span class="truncate text-on-surface-variant type-body-medium">
      {messagePreview(editing ?? replying ?? undefined)}
    </span>
  </div>
  <IconButton title={IS_MOBILE ? cancel : cancel + " (Esc)"} aria-label={cancel} onclick={oncancel}>
    <Icon name="close" />
  </IconButton>
</div>
