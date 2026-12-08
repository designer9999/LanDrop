<!--
  Full-window media viewer. Full-resolution images and streamed video from the
  asset protocol; ← → (or swipe) moves through the conversation's media;
  wheel / double-click zooms, drag pans; Esc closes.

  A full-window Overlay: the layer, the focus trap, Escape and the fade are
  its. The viewer is always dark, whatever the app's theme, because pictures
  are best seen against black: it carries the theme's dark scheme as its own,
  so everything in it uses the ordinary colour roles.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import LoadingIndicator from "$lib/ui/LoadingIndicator.svelte";
  import Overlay from "$lib/ui/Overlay.svelte";
  import { downloadFile } from "$lib/platform/android";
  import { copyImageToClipboard } from "$lib/platform/clipboard";
  import { openFile, showInExplorer } from "$lib/platform/files";
  import { getMediaUrl, releaseMediaUrl } from "$lib/platform/media";
  import { IS_MOBILE } from "$lib/platform/platform";
  import type { MessageAttachment } from "$lib/state/model";
  import { notify } from "$lib/state/snackbar.svelte";
  import { schemeStyle } from "$lib/theme/apply-theme";
  import { getThemeState } from "$lib/theme/theme-store.svelte";
  import { errorText } from "$lib/utils/errors";
  import {
    KEY_STEP,
    NO_ZOOM,
    WHEEL_STEP,
    canPan,
    panFrom,
    toggleZoom,
    zoomBy,
    type ZoomPan,
  } from "./zoom-pan";

  interface Props {
    open: boolean;
    items: MessageAttachment[];
    index: number;
    onclose: () => void;
  }

  let { open = $bindable(false), items, index = $bindable(0), onclose }: Props = $props();

  const theme = getThemeState();
  const item = $derived(items[index]);
  const isImage = $derived(item?.type === "image");
  let src = $state<string | null>(null);
  let failed = $state(false);
  let view = $state.raw<ZoomPan>(NO_ZOOM);
  /** Where the pointer and the image were when a drag began; null while not dragging. */
  let drag: { x: number; y: number; from: { x: number; y: number } } | null = null;
  /** A horizontal swipe on a touch screen steps to the next or previous item. */
  function swipe(element: HTMLElement) {
    let startX = 0;
    const start = (event: TouchEvent) => (startX = event.touches[0].clientX);
    const end = (event: TouchEvent) => {
      if (canPan(view)) return;
      const dx = event.changedTouches[0].clientX - startX;
      if (Math.abs(dx) > 60) go(dx < 0 ? 1 : -1);
    };
    element.addEventListener("touchstart", start, { passive: true });
    element.addEventListener("touchend", end);
    return () => {
      element.removeEventListener("touchstart", start);
      element.removeEventListener("touchend", end);
    };
  }

  $effect(() => {
    const current = item;
    if (!current) return;
    let cancelled = false;
    // An Android content:// file is a counted Blob: hand the URL back when
    // the viewer moves to another item or closes.
    let held: string | null = null;
    src = null;
    failed = false;
    view = NO_ZOOM;
    void getMediaUrl(current.path, { name: current.name, kind: mediaKind(current) }).then((url) => {
      if (cancelled) {
        releaseMediaUrl(url);
        return;
      }
      held = url;
      src = url;
      failed = !url;
    });
    return () => {
      cancelled = true;
      releaseMediaUrl(held);
    };
  });

  function mediaKind(attachment: MessageAttachment): "image" | "video" {
    return attachment.type === "video" ? "video" : "image";
  }

  function go(step: number) {
    const next = index + step;
    if (next >= 0 && next < items.length) index = next;
  }

  function handleKeydown(event: KeyboardEvent) {
    // A focused video keeps its own keys: the arrows seek, space plays.
    if (event.target instanceof HTMLVideoElement) return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      go(1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      go(-1);
    } else if ((event.key === "+" || event.key === "=") && isImage) {
      view = zoomBy(view, KEY_STEP);
    } else if (event.key === "-" && isImage) {
      view = zoomBy(view, 1 / KEY_STEP);
    } else if (event.key === "0") {
      view = NO_ZOOM;
    }
  }

  function handleWheel(event: WheelEvent) {
    if (!isImage) return;
    event.preventDefault();
    view = zoomBy(view, event.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP);
  }

  function handleDoubleClick() {
    if (!isImage) return;
    view = toggleZoom(view);
  }

  function handlePointerDown(event: PointerEvent) {
    if (!canPan(view) || event.button !== 0) return;
    drag = { x: event.clientX, y: event.clientY, from: { x: view.x, y: view.y } };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  function handlePointerMove(event: PointerEvent) {
    if (!drag) return;
    view = panFrom(view, drag.from, event.clientX - drag.x, event.clientY - drag.y);
  }

  async function copyImage() {
    if (!item) return;
    try {
      await copyImageToClipboard(item.path);
      notify("Image copied");
    } catch (error) {
      notify(`Couldn't copy image: ${errorText(error)}`);
    }
  }

  async function save() {
    if (!item) return;
    try {
      await downloadFile(item.path);
      notify(`Saved ${item.name}`);
    } catch (error) {
      notify(`Save failed: ${errorText(error)}`);
    }
  }

  function showInFolder() {
    if (item) showInExplorer(item.path).catch((error) => notify(errorText(error)));
  }

  function openWithDefaultApp() {
    if (item) openFile(item.path).catch((error) => notify(errorText(error)));
  }
</script>

<Overlay
  bind:open
  placement="fullscreen"
  scrim={false}
  aria-label={item ? `${item.name}, ${index + 1} of ${items.length}` : "Media"}
  {onclose}
  onkeydown={handleKeydown}
>
  {#snippet children({ close })}
    <div class="viewer" style={schemeStyle(theme.darkTokens, true)} {@attach swipe}>
      <header class="bar">
        <IconButton title="Close (Esc)" aria-label="Close" onclick={close}>
          <Icon name="arrow_back" />
        </IconButton>
        <div class="title">
          <span class="title-name type-title-medium">{item?.name}</span>
          {#if items.length > 1}
            <span class="title-count type-body-small">{index + 1} of {items.length}</span>
          {/if}
        </div>
        {#if isImage && !IS_MOBILE}
          <IconButton title="Copy image" onclick={copyImage}>
            <Icon name="content_copy" />
          </IconButton>
        {/if}
        {#if IS_MOBILE}
          <IconButton title="Save" onclick={save}>
            <Icon name="download" />
          </IconButton>
        {:else}
          <IconButton title="Show in folder" onclick={showInFolder}>
            <Icon name="folder_open" />
          </IconButton>
          <IconButton title="Open with default app" onclick={openWithDefaultApp}>
            <Icon name="open_in_new" />
          </IconButton>
        {/if}
      </header>

      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="stage"
        onclick={(event) => {
          if (event.target === event.currentTarget && !canPan(view)) close();
        }}
        onwheel={handleWheel}
      >
        {#if failed}
          <div class="missing type-body-medium" role="status">
            <Icon name={isImage ? "hide_image" : "videocam_off"} size={40} />
            <span class="type-title-medium">This file is no longer available</span>
            <span>It may have been moved, renamed or deleted since it was sent.</span>
          </div>
        {:else if src && item?.type === "video"}
          <!-- svelte-ignore a11y_media_has_caption -->
          <video {src} controls autoplay playsinline class="media" onerror={() => (failed = true)}
          ></video>
        {:else if src}
          <img
            {src}
            alt={item?.name}
            class="media"
            class:media-zoomed={canPan(view)}
            draggable="false"
            style:transform="scale({view.scale}) translate({view.x}px, {view.y}px)"
            ondblclick={handleDoubleClick}
            onpointerdown={handlePointerDown}
            onpointermove={handlePointerMove}
            onpointerup={() => (drag = null)}
            onerror={() => (failed = true)}
          />
        {:else}
          <LoadingIndicator aria-label="Loading {item?.name ?? 'media'}" />
        {/if}

        <!-- Tonal icon buttons on a container of their own instead of a
             veil, with the chevron drawn bold (40dp) so it holds up over any
             picture. -->
        {#if index > 0}
          <span class="nav nav-previous">
            <IconButton
              variant="tonal"
              size="medium"
              bold
              class="shadow-level2"
              title="Previous (←)"
              onclick={() => go(-1)}
            >
              <Icon name="chevron_left" />
            </IconButton>
          </span>
        {/if}
        {#if index < items.length - 1}
          <span class="nav nav-next">
            <IconButton
              variant="tonal"
              size="medium"
              bold
              class="shadow-level2"
              title="Next (→)"
              onclick={() => go(1)}
            >
              <Icon name="chevron_right" />
            </IconButton>
          </span>
        {/if}
      </div>
    </div>
  {/snippet}
</Overlay>

<style>
  .viewer {
    --app-icon-grade: var(--md-spec-icon-grade-on-dark);
    display: flex;
    flex-direction: column;
    block-size: 100%;
    background-color: var(--md-sys-color-surface-container-lowest);
    color: var(--md-sys-color-on-surface);
  }
  .bar {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: var(--md-comp-app-bar-icon-button-space);
    min-block-size: var(--md-comp-app-bar-small-container-height);
    padding-inline: var(--md-comp-app-bar-leading-space) var(--md-comp-app-bar-trailing-space);
  }
  .title {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-inline-size: 0;
    padding-inline: var(--md-sys-measurement-space100);
  }
  .title-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .title-count {
    color: var(--md-sys-color-on-surface-variant);
    font-variant-numeric: tabular-nums;
  }
  .stage {
    position: relative;
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    min-block-size: 0;
    padding: 0 var(--md-sys-measurement-space100) var(--md-spec-layout-margin-compact);
    overflow: hidden;
  }
  .media {
    max-inline-size: 100%;
    max-block-size: 100%;
    border-radius: var(--md-sys-shape-corner-extra-small);
    object-fit: contain;
    user-select: none;
    transition: transform var(--app-motion-spring-fast-effects);
  }
  /* While it is dragged the picture follows the pointer exactly. */
  .media-zoomed {
    cursor: grab;
    transition: none;
  }
  .nav {
    position: absolute;
    inset-block-start: 50%;
    display: flex;
    translate: 0 -50%;
  }
  .nav-previous {
    inset-inline-start: var(--md-sys-measurement-space150);
  }
  .nav-next {
    inset-inline-end: var(--md-sys-measurement-space150);
  }
  .missing {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--md-sys-measurement-space100);
    max-inline-size: var(--app-notice-text-max-width);
    color: var(--md-sys-color-on-surface-variant);
    text-align: center;
  }
  .missing .type-title-medium {
    color: var(--md-sys-color-on-surface);
  }
</style>
