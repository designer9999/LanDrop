<!--
  Image or video tile. Loads only once scrolled near the viewport; images use
  the cached Rust thumbnail, videos show their first frame through the asset
  protocol (range requests — the file is never copied into memory). The one
  exception is an Android content:// file, which the platform layer copies into a
  shared, counted Blob.

  What is drawn over the picture (the play mark, a video's length, "+3") sits
  on a veil of the inverse surface, the pair that reads over any picture.
-->
<script lang="ts">
  import { onDestroy } from "svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import {
    getMediaUrl,
    getThumbnail,
    noteShape,
    releaseMediaUrl,
    shapeOf,
    thumbnailShown,
  } from "$lib/platform/media";
  import { IS_WINDOWS } from "$lib/platform/platform";
  import type { MessageAttachment } from "$lib/state/model";
  import { formatDuration } from "$lib/utils/video-utils";

  interface Props {
    attachment: MessageAttachment;
    /** A single picture, shown in its own shape; otherwise a tile that fills its cell. */
    large?: boolean;
    /** How many more pictures the message has than its grid shows; drawn over this tile. */
    more?: number;
    onopen?: () => void;
  }

  let { attachment, large = false, more = 0, onopen }: Props = $props();

  let host: HTMLElement | undefined = $state();
  let visible = $state(false);
  let src = $state<string | null>(null);
  let failed = $state(false);
  let loaded = $state(false);
  let duration = $state(0);
  // svelte-ignore state_referenced_locally
  let aspect = $state(shapeOf(attachment.path));
  let preview: HTMLVideoElement | undefined = $state();
  let hovering = $state(false);
  let playing = $state(false);

  const isVideo = $derived(attachment.type === "video");
  const kind = $derived(isVideo ? "video" : "picture");
  const thumbnailPx = $derived(large ? 640 : 320);

  function stopPreview() {
    hovering = false;
  }

  // A pointer can arrive before the URL or metadata. Pause in place so a
  // second hover resumes the clip. The full viewer owns sound and seeking.
  $effect(() => {
    if (!hovering || !preview || !loaded) return;
    const video = preview;
    video.muted = true;
    void video.play().catch(() => {
      // Leaving during startup interrupts play. Clicking still opens the viewer.
    });
    window.addEventListener("blur", stopPreview);
    document.addEventListener("visibilitychange", stopPreview);
    return () => {
      video.pause();
      window.removeEventListener("blur", stopPreview);
      document.removeEventListener("visibilitychange", stopPreview);
    };
  });

  $effect(() => {
    if (!host) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          visible = true;
          observer.disconnect();
        }
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(host);
    return () => observer.disconnect();
  });

  // The URL this tile holds. An Android content:// file is a Blob counted by
  // its users, so each URL taken is handed back: when another replaces it
  // (the tile keeps showing the old one until then) and when the tile goes.
  let held: string | null = null;

  function hold(url: string | null) {
    releaseMediaUrl(held);
    held = url;
  }

  $effect(() => {
    if (!visible) return;
    const path = attachment.path;
    const hint = { name: attachment.name, kind: isVideo ? "video" : "image" } as const;
    let cancelled = false;
    failed = false;
    loaded = false;
    const load = isVideo ? getMediaUrl(path, hint) : getThumbnail(path, thumbnailPx, hint);
    void load.then((url) => {
      if (cancelled) {
        releaseMediaUrl(url);
        return;
      }
      hold(url);
      src = url;
      failed = !url;
    });
    return () => {
      cancelled = true;
    };
  });

  onDestroy(() => hold(null));
</script>

<button
  bind:this={host}
  type="button"
  class="thumb focus-ring-inner"
  class:thumb-large={large}
  class:thumb-loaded={loaded}
  style:aspect-ratio={large && aspect ? Math.min(Math.max(aspect, 0.6), 2.2) : null}
  aria-label="Open {kind} {attachment.name}{more > 0 ? `, and ${more} more` : ''}"
  onpointerenter={(event) => {
    hovering = IS_WINDOWS && isVideo && event.pointerType === "mouse";
  }}
  onpointerleave={stopPreview}
  onpointercancel={stopPreview}
  onclick={(event) => {
    event.stopPropagation();
    stopPreview();
    onopen?.();
  }}
>
  {#if failed}
    <span class="thumb-missing type-body-small">
      <Icon name={isVideo ? "videocam_off" : "hide_image"} />
      <span>Not available</span>
    </span>
  {:else if src && isVideo}
    <video
      bind:this={preview}
      src="{src}#t=0.1"
      preload="metadata"
      muted
      loop={IS_WINDOWS}
      playsinline
      tabindex="-1"
      onplaying={() => (playing = true)}
      onpause={() => (playing = false)}
      onloadedmetadata={(event) => {
        const video = event.currentTarget;
        duration = video.duration;
        aspect = noteShape(attachment.path, video.videoWidth, video.videoHeight);
        loaded = true;
      }}
      onerror={() => (failed = true)}
    ></video>
  {:else if src}
    <img
      {src}
      alt=""
      decoding="async"
      draggable="false"
      onload={(event) => {
        const image = event.currentTarget as HTMLImageElement;
        aspect = noteShape(attachment.path, image.naturalWidth, image.naturalHeight);
        thumbnailShown(attachment.path, image, thumbnailPx);
        loaded = true;
      }}
      onerror={() => (failed = true)}
    />
  {/if}
  {#if isVideo && !failed && more === 0}
    {#if !hovering || !playing}
      <span class="thumb-play media-veil"><Icon name="play_arrow" filled /></span>
    {/if}
    {#if Number.isFinite(duration) && duration > 0}
      <span class="thumb-duration media-veil type-body-small">{formatDuration(duration)}</span>
    {/if}
  {/if}
  {#if more > 0}
    <span class="thumb-more media-veil type-title-large">+{more}</span>
  {/if}
</button>

<style>
  .thumb {
    position: relative;
    display: block;
    inline-size: 100%;
    block-size: 100%;
    min-block-size: 0;
    padding: 0;
    border: 0;
    /* The placeholder while the picture loads: a quiet block, no shimmer. */
    background-color: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface-variant);
    overflow: hidden;
    cursor: zoom-in;
  }
  .thumb-large {
    block-size: auto;
    aspect-ratio: 4 / 3;
    max-block-size: var(--app-bubble-media-max-height);
  }
  .thumb img,
  .thumb video {
    display: block;
    inline-size: 100%;
    block-size: 100%;
    object-fit: cover;
    opacity: 0;
    transition: opacity var(--app-motion-spring-default-effects);
  }
  .thumb-loaded img,
  .thumb-loaded video {
    opacity: 1;
  }
  .thumb-missing {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--md-sys-measurement-space50);
    cursor: default;
  }
  .thumb-play {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    inline-size: var(--md-spec-target-size);
    block-size: var(--md-spec-target-size);
    margin: auto;
    border-radius: var(--md-sys-shape-corner-full);
    pointer-events: none;
  }
  .thumb-duration {
    position: absolute;
    inset-block-end: var(--md-sys-measurement-space100);
    inset-inline-start: var(--md-sys-measurement-space100);
    padding: var(--md-sys-measurement-space25) var(--md-sys-measurement-space100);
    border-radius: var(--md-sys-shape-corner-full);
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }
  .thumb-more {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }
</style>
