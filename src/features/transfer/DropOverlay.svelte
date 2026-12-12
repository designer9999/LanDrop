<!--
  Shown over the conversation while files are dragged over the window: where
  they will go if they are dropped. It fades in and its content rises once;
  nothing keeps moving while the files are held.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";

  interface Props {
    peerAlias?: string;
  }

  let { peerAlias }: Props = $props();
</script>

<div
  class="absolute inset-0 layer-raised flex p-(--md-spec-layout-margin-compact) bg-surface pointer-events-none enter-fade"
  role="status"
>
  <div
    class="flex flex-1 items-center justify-center p-(--md-spec-layout-margin) border-2 border-dashed border-primary rounded-extra-large bg-surface-container"
  >
    <div
      class="flex flex-col items-center text-center gap-2 max-w-(--app-notice-text-max-width) text-on-surface enter-rise"
    >
      <span
        class="grid place-items-center size-18 mb-2 rounded-extra-large bg-primary text-on-primary"
      >
        <Icon name="upload_file" size={32} />
      </span>
      <span class="type-title-large">Drop to attach</span>
      <span class="text-on-surface-variant type-body-medium">
        {peerAlias
          ? "Add these files to your message to " + peerAlias + "."
          : "Choose a device after you drop the files."}
        Nothing is sent until you press Send.
      </span>
    </div>
  </div>
</div>
