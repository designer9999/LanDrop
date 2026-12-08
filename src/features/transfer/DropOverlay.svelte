<!--
  Shown over the conversation while files are dragged over the window: where
  they will go if they are dropped. It fades in and its content rises once;
  nothing keeps moving while the files are held.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";

  interface Props {
    peerAlias: string;
  }

  let { peerAlias }: Props = $props();
</script>

<div class="drop enter-fade" role="status">
  <div class="drop-zone">
    <div class="drop-content enter-rise">
      <span class="drop-mark"><Icon name="upload_file" size={32} /></span>
      <span class="type-title-large">Drop to attach</span>
      <span class="drop-hint type-body-medium">
        The files are added to your message to {peerAlias}. Nothing is sent until you press Send.
      </span>
    </div>
  </div>
</div>

<style>
  .drop {
    position: absolute;
    inset: 0;
    z-index: var(--app-layer-raised);
    display: flex;
    padding: var(--md-spec-layout-margin-compact);
    background-color: var(--md-sys-color-surface);
    pointer-events: none;
  }
  .drop-zone {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--md-spec-layout-margin);
    border: var(--md-comp-switch-track-outline-width) dashed var(--md-sys-color-primary);
    border-radius: var(--md-sys-shape-corner-extra-large);
    background-color: var(--md-sys-color-surface-container);
  }
  .drop-content {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--md-sys-measurement-space100);
    max-inline-size: var(--app-notice-text-max-width);
    color: var(--md-sys-color-on-surface);
    text-align: center;
  }
  .drop-mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    inline-size: var(--md-sys-measurement-space900);
    block-size: var(--md-sys-measurement-space900);
    margin-block-end: var(--md-sys-measurement-space100);
    border-radius: var(--md-sys-shape-corner-extra-large);
    background-color: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
  }
  .drop-hint {
    color: var(--md-sys-color-on-surface-variant);
  }
</style>
