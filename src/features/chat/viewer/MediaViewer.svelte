<!--
  Full-window media viewer. Full-resolution images and streamed video from the
  asset protocol; ← → (or swipe) moves through the conversation's media;
  wheel / double-click zooms, drag pans; Esc closes.

  A full-window Overlay: the layer, the focus trap, Escape and the fade are
  its. The viewer is always dark, whatever the app's theme, because pictures
  are best seen against black: it carries the theme's dark scheme as its own,
  so everything in it uses the ordinary colour roles.

  A photo of a dozen megapixels takes a while to read and decode. Until then
  the thumbnail the reader just clicked stands in its place, at its size.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import LoadingIndicator from "$lib/ui/LoadingIndicator.svelte";
  import Overlay from "$lib/ui/Overlay.svelte";
  import { saveToDevice } from "../save-to-device";
  import { copyImageToClipboard } from "$lib/platform/clipboard";
  import { showInExplorer } from "$lib/platform/files";
  import { getMediaUrl, releaseMediaUrl, standInFor } from "$lib/platform/media";
  import { IS_MOBILE } from "$lib/platform/platform";
  import { isContentUri } from "$lib/platform/android";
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
  /** The picture itself has been decoded: it can be painted without a gap. */
  let decoded = $state(false);
  const standIn = $derived(isImage && !decoded ? standInFor(item.path) : null);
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
    decoded = false;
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

  function toggleImageZoom() {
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

  function showInFolder() {
    if (item) showInExplorer(item.path).catch((error) => notify(errorText(error)));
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
    <div
      class="viewer flex flex-col h-full bg-surface-container-lowest text-on-surface"
      style={schemeStyle(theme.darkTokens, true)}
      {@attach swipe}
    >
      <header class="app-bar gap-0">
        <IconButton title={IS_MOBILE ? "Close" : "Close (Esc)"} aria-label="Close" onclick={close}>
          <Icon name="arrow_back" />
        </IconButton>
        <div class="flex flex-col min-w-0 flex-1 px-2">
          <span class="truncate type-title-medium">{item?.name}</span>
          {#if items.length > 1}
            <span class="text-on-surface-variant tabular-nums type-body-small">
              {index + 1} of {items.length}
            </span>
          {/if}
        </div>
        {#if isImage && src && !failed}
          <IconButton title={canPan(view) ? "Reset zoom" : "Zoom in"} onclick={toggleImageZoom}>
            <Icon name={canPan(view) ? "zoom_out" : "zoom_in"} />
          </IconButton>
        {/if}
        {#if isImage && !IS_MOBILE}
          <IconButton title="Copy image" onclick={copyImage}>
            <Icon name="content_copy" />
          </IconButton>
        {/if}
        {#if IS_MOBILE && !isContentUri(item.path)}
          <IconButton title="Save" onclick={() => saveToDevice([item])}>
            <Icon name="download" />
          </IconButton>
        {:else if !IS_MOBILE}
          <IconButton title="Show in folder" onclick={showInFolder}>
            <Icon name="folder_open" />
          </IconButton>
        {/if}
      </header>

      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="relative flex flex-1 min-h-0 items-center justify-center px-2 pb-(--md-spec-layout-margin-compact) overflow-hidden"
        onclick={(event) => {
          if (event.target === event.currentTarget && !canPan(view)) close();
        }}
        onwheel={handleWheel}
      >
        {#if failed}
          <div
            class="flex flex-col items-center gap-2 max-w-(--app-notice-text-max-width) text-on-surface-variant text-center type-body-medium"
            role="status"
          >
            <Icon name={isImage ? "hide_image" : "videocam_off"} size={40} />
            <span class="text-on-surface type-title-medium">This file is no longer available</span>
            <span>It may have been moved, renamed or deleted since it was sent.</span>
          </div>
        {:else if src && item?.type === "video"}
          <!-- svelte-ignore a11y_media_has_caption -->
          <video {src} controls autoplay playsinline class="media" onerror={() => (failed = true)}
          ></video>
        {:else if src || standIn}
          {#if standIn}
            <img src={standIn} alt="" class="stand-in" draggable="false" />
          {/if}
          <img
            {src}
            alt={item?.name}
            class="media"
            class:media-waiting={!!standIn}
            class:media-zoomed={canPan(view)}
            draggable="false"
            style:transform="scale({view.scale}) translate({view.x}px, {view.y}px)"
            ondblclick={toggleImageZoom}
            onpointerdown={handlePointerDown}
            onpointermove={handlePointerMove}
            onpointerup={() => (drag = null)}
            onload={(event) => {
              // Unless the viewer has moved on to another picture meanwhile.
              const loaded = src;
              const show = () => (decoded ||= src === loaded);
              void (event.currentTarget as HTMLImageElement).decode().then(show, show);
            }}
            onerror={() => (failed = true)}
          />
        {:else}
          <LoadingIndicator aria-label="Loading {item?.name ?? 'media'}" />
        {/if}

        <!-- Tonal icon buttons on a container of their own instead of a
             veil, with the chevron drawn bold (40dp) so it holds up over any
             picture. -->
        {#if index > 0}
          <span class="absolute top-1/2 -translate-y-1/2 start-3">
            <IconButton
              variant="tonal"
              size="medium"
              bold
              class="shadow-level2"
              title={IS_MOBILE ? "Previous" : "Previous (←)"}
              onclick={() => go(-1)}
            >
              <Icon name="chevron_left" />
            </IconButton>
          </span>
        {/if}
        {#if index < items.length - 1}
          <span class="absolute top-1/2 -translate-y-1/2 end-3">
            <IconButton
              variant="tonal"
              size="medium"
              bold
              class="shadow-level2"
              title={IS_MOBILE ? "Next" : "Next (→)"}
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
  }
  .media {
    max-inline-size: 100%;
    max-block-size: 100%;
    border-radius: var(--md-sys-shape-corner-extra-small);
    object-fit: contain;
    user-select: none;
    transition: transform var(--app-motion-spring-fast-effects);
  }
  /* The thumbnail, where the picture will be: as large as fits. */
  .stand-in {
    position: absolute;
    inset: 0 var(--md-sys-measurement-space100) var(--md-spec-layout-margin-compact);
    inline-size: calc(100% - 2 * var(--md-sys-measurement-space100));
    block-size: calc(100% - var(--md-spec-layout-margin-compact));
    object-fit: contain;
  }
  .media-waiting {
    visibility: hidden;
  }
  /* While it is dragged the picture follows the pointer exactly. */
  .media-zoomed {
    cursor: grab;
    transition: none;
  }
</style>
