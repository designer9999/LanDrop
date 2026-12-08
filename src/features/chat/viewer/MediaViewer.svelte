<!--
  Full-screen media viewer. Full-resolution images and streamed video from the
  asset protocol; ← → (or swipe) moves through the conversation's media;
  wheel / double-click zooms, drag pans; Esc closes.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import { downloadFile } from "$lib/platform/android";
  import { copyImageToClipboard } from "$lib/platform/clipboard";
  import { openFile, showInExplorer } from "$lib/platform/files";
  import { getMediaUrl, releaseMediaUrl } from "$lib/platform/media";
  import { IS_MOBILE } from "$lib/platform/platform";
  import type { MessageAttachment } from "$lib/state/model";
  import { notify } from "$lib/state/snackbar.svelte";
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
    items: MessageAttachment[];
    index: number;
    onclose: () => void;
  }

  let { items, index = $bindable(0), onclose }: Props = $props();

  const item = $derived(items[index]);
  let src = $state<string | null>(null);
  let failed = $state(false);
  let view = $state.raw<ZoomPan>(NO_ZOOM);
  /** Where the pointer and the image were when a drag began; null while not dragging. */
  let drag: { x: number; y: number; from: { x: number; y: number } } | null = null;
  let touchStartX = 0;
  let root: HTMLDivElement | undefined = $state();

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

  $effect(() => {
    root?.focus();
  });

  function mediaKind(attachment: MessageAttachment): "image" | "video" {
    return attachment.type === "video" ? "video" : "image";
  }

  function go(step: number) {
    const next = index + step;
    if (next >= 0 && next < items.length) index = next;
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      onclose();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      go(1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      go(-1);
    } else if ((event.key === "+" || event.key === "=") && item?.type === "image") {
      view = zoomBy(view, KEY_STEP);
    } else if (event.key === "-" && item?.type === "image") {
      view = zoomBy(view, 1 / KEY_STEP);
    } else if (event.key === "0") {
      view = NO_ZOOM;
    }
  }

  function handleWheel(event: WheelEvent) {
    if (item?.type !== "image") return;
    event.preventDefault();
    view = zoomBy(view, event.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP);
  }

  function handleDoubleClick() {
    if (item?.type !== "image") return;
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

<div
  bind:this={root}
  class="viewer"
  role="dialog"
  aria-modal="true"
  data-modal-layer
  aria-label={item?.name ?? "Media"}
  tabindex="-1"
  onkeydown={handleKeydown}
  ontouchstart={(event) => (touchStartX = event.touches[0].clientX)}
  ontouchend={(event) => {
    if (canPan(view)) return;
    const dx = event.changedTouches[0].clientX - touchStartX;
    if (Math.abs(dx) > 60) go(dx < 0 ? 1 : -1);
  }}
>
  <header class="bar">
    <button class="tool" onclick={onclose} aria-label="Close" title="Close (Esc)">
      <Icon name="arrow_back" size={22} />
    </button>
    <div class="title">
      <span class="name">{item?.name}</span>
      {#if items.length > 1}<span class="count">{index + 1} of {items.length}</span>{/if}
    </div>
    {#if item?.type === "image" && !IS_MOBILE}
      <button class="tool" onclick={copyImage} aria-label="Copy image" title="Copy image">
        <Icon name="content_copy" size={20} />
      </button>
    {/if}
    {#if IS_MOBILE}
      <button class="tool" onclick={save} aria-label="Save" title="Save">
        <Icon name="download" size={20} />
      </button>
    {:else}
      <button
        class="tool"
        onclick={showInFolder}
        aria-label="Show in folder"
        title="Show in folder"
      >
        <Icon name="folder_open" size={20} />
      </button>
      <button
        class="tool"
        onclick={openWithDefaultApp}
        aria-label="Open with default app"
        title="Open with default app"
      >
        <Icon name="open_in_new" size={20} />
      </button>
    {/if}
  </header>

  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="stage"
    onclick={(event) => {
      if (event.target === event.currentTarget && !canPan(view)) onclose();
    }}
    onwheel={handleWheel}
  >
    {#if failed}
      <div class="missing">
        <Icon name="hide_image" size={40} />
        <span>This file is no longer available. It may have been moved or deleted.</span>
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
        class:zoomed={canPan(view)}
        draggable="false"
        style:transform="scale({view.scale}) translate({view.x}px, {view.y}px)"
        ondblclick={handleDoubleClick}
        onpointerdown={handlePointerDown}
        onpointermove={handlePointerMove}
        onpointerup={() => (drag = null)}
        onerror={() => (failed = true)}
      />
    {:else}
      <div class="spinner" aria-label="Loading"></div>
    {/if}

    {#if index > 0}
      <button class="nav nav-prev" onclick={() => go(-1)} aria-label="Previous">
        <Icon name="chevron_left" size={28} />
      </button>
    {/if}
    {#if index < items.length - 1}
      <button class="nav nav-next" onclick={() => go(1)} aria-label="Next">
        <Icon name="chevron_right" size={28} />
      </button>
    {/if}
  </div>
</div>

<style>
  .viewer {
    position: fixed;
    inset: 0;
    z-index: 900;
    display: flex;
    flex-direction: column;
    background: color-mix(in srgb, black 92%, var(--md-sys-color-surface));
    color: white;
    outline: none;
    animation: fade 160ms ease-out;
  }
  @keyframes fade {
    from {
      opacity: 0;
    }
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 8px;
    flex-shrink: 0;
  }
  .title {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    padding: 0 8px;
  }
  .name {
    font-size: 14px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .count {
    font-size: 12px;
    opacity: 0.7;
  }
  .tool {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 40px;
    border: none;
    border-radius: 20px;
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
  .tool:hover {
    background: rgb(255 255 255 / 0.12);
  }
  .stage {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    padding: 0 8px 16px;
  }
  .media {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    border-radius: 4px;
    transition: transform 160ms ease-out;
    user-select: none;
  }
  .media.zoomed {
    cursor: grab;
    transition: none;
  }
  .nav {
    position: absolute;
    top: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 48px;
    height: 48px;
    margin-top: -24px;
    border: none;
    border-radius: 24px;
    background: rgb(255 255 255 / 0.12);
    color: white;
    cursor: pointer;
    backdrop-filter: blur(8px);
  }
  .nav:hover {
    background: rgb(255 255 255 / 0.22);
  }
  .nav-prev {
    left: 12px;
  }
  .nav-next {
    right: 12px;
  }
  .missing {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    max-width: 320px;
    text-align: center;
    opacity: 0.8;
    font-size: 14px;
  }
  .spinner {
    width: 40px;
    height: 40px;
    border-radius: 50%;
    border: 4px solid rgb(255 255 255 / 0.2);
    border-top-color: white;
    animation: spin 0.9s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
