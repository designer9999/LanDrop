/**
 * URLs the webview can show an image or video from.
 *
 * Filesystem media is served straight from disk by the asset protocol once
 * Rust has added that exact file to the scope; video gets HTTP range requests
 * instead of being copied whole into a Blob. Android content:// URIs, which
 * the asset protocol cannot read, are copied into Blob URLs held by a
 * reference-counted, byte-budgeted cache. Hand every URL from getMediaUrl or
 * getThumbnail back to releaseMediaUrl once its tile or viewer is done with it.
 */
import { convertFileSrc } from "@tauri-apps/api/core";
import { invokeCommand } from "./bridge";
import { canThumbnail, mediaMimeFromName } from "$lib/utils/file-utils";
import { isContentUri, readContentUri } from "./android";
import { BlobUrlCache, BLOB_CACHE_BUDGET_BYTES } from "./blob-url-cache";
import type { MediaHint } from "./types";

const allowedMedia = new Map<string, Promise<boolean>>();
/** Scope requests made in the same tick, answered by one IPC call. */
let pendingScope: { paths: string[]; allowed: Promise<Set<string>> } | null = null;

/** Batch scope requests made in the same tick into one IPC call. */
function requestMediaScope(path: string): Promise<boolean> {
  const cached = allowedMedia.get(path);
  if (cached) return cached;
  if (!pendingScope) {
    const paths: string[] = [];
    const allowed = new Promise<Set<string>>((resolve) => {
      queueMicrotask(() => {
        pendingScope = null;
        invokeCommand<string[]>("allow_media_paths", { paths })
          .then((granted) => resolve(new Set(granted)))
          .catch(() => resolve(new Set()));
      });
    });
    pendingScope = { paths, allowed };
  }
  pendingScope.paths.push(path);
  const result = pendingScope.allowed.then((allowed) => allowed.has(path));
  allowedMedia.set(path, result);
  void result.then((ok) => {
    if (!ok) allowedMedia.delete(path);
  });
  return result;
}

const contentBlobs = new BlobUrlCache(BLOB_CACHE_BUDGET_BYTES, (url) => {
  try {
    URL.revokeObjectURL(url);
  } catch {
    /* ignore */
  }
});
const pendingContentReads = new Map<string, Promise<string | null>>();

/** Blob URL for an Android content:// URI; the caller holds one cache reference. */
async function contentMediaUrl(uri: string, hint: MediaHint): Promise<string | null> {
  const cached = contentBlobs.acquire(uri);
  if (cached) return cached;

  const pending = pendingContentReads.get(uri);
  if (pending) {
    // Share the read in flight, then take our own reference. If the first
    // consumer already released it and it was evicted, read it again.
    const url = await pending;
    return url ? (contentBlobs.acquire(uri) ?? contentMediaUrl(uri, hint)) : null;
  }

  const read = (async () => {
    try {
      const data = await readContentUri(uri);
      const blob = new Blob([data], { type: mediaMimeFromName(hint.name || uri, hint.kind) });
      const url = URL.createObjectURL(blob);
      contentBlobs.insert(uri, url, blob.size);
      return url;
    } catch {
      return null;
    } finally {
      pendingContentReads.delete(uri);
    }
  })();
  pendingContentReads.set(uri, read);
  return read;
}

/** Full-resolution URL for an image or video (null if not displayable). */
export async function getMediaUrl(path: string, hint: MediaHint = {}): Promise<string | null> {
  if (!path) return null;
  if (isContentUri(path)) return contentMediaUrl(path, hint);
  return (await requestMediaScope(path)) ? convertFileSrc(path) : null;
}

const thumbnailUrls = new Map<string, Promise<string | null>>();
/** Width over height of the pictures and videos that have been on the page. */
const shapes = new Map<string, number>();
/** The largest thumbnail a tile has shown of each picture that is larger still. */
const standIns = new Map<string, { url: string; size: number }>();

/** Small cached JPEG for lists and bubbles; generated once by Rust, reused after. */
export function getThumbnail(
  path: string,
  maxPx = 320,
  hint: MediaHint = {},
): Promise<string | null> {
  if (isContentUri(path)) return contentMediaUrl(path, hint);
  // Formats the backend cannot decode (AVIF, APNG) are shown as they are.
  if (!canThumbnail(path)) return getMediaUrl(path, hint);
  const key = `${maxPx}|${path}`;
  const cached = thumbnailUrls.get(key);
  if (cached) return cached;
  const load = invokeCommand<string | null>("get_thumbnail", { path, maxPx })
    .then((thumbPath) => (thumbPath ? convertFileSrc(thumbPath) : null))
    .catch(() => null);
  thumbnailUrls.set(key, load);
  void load.then((url) => {
    if (!url) thumbnailUrls.delete(key);
  });
  return load;
}

/** Remember the shape of a picture or video, and say what it is as a ratio of width to height. */
export function noteShape(path: string, width: number, height: number): number | null {
  if (width > 0 && height > 0) shapes.set(path, width / height);
  return shapeOf(path);
}

/** The shape of a picture or video that has been shown before, so that it opens at its size. */
export function shapeOf(path: string): number | null {
  return shapes.get(path) ?? null;
}

/**
 * A tile shows a thumbnail made to fit `maxPx`. One that came out smaller is
 * the whole picture, which loads as fast as any stand-in for it. So is what a
 * tile shows of a content:// file, and that URL is revoked some time later.
 */
export function thumbnailShown(
  path: string,
  thumbnail: Pick<HTMLImageElement, "src" | "naturalWidth" | "naturalHeight">,
  maxPx: number,
): void {
  if (isContentUri(path)) return;
  const size = Math.max(thumbnail.naturalWidth, thumbnail.naturalHeight);
  if (size < maxPx || size <= (standIns.get(path)?.size ?? 0)) return;
  standIns.set(path, { url: thumbnail.src, size });
}

/** What can stand in for a picture until it has loaded: a thumbnail on screen, or null. */
export function standInFor(path: string): string | null {
  return standIns.get(path)?.url ?? null;
}

/**
 * Give back a URL from getMediaUrl or getThumbnail. A content:// Blob drops one
 * cache reference and is revoked once nothing shows it and the cache is over
 * its byte budget; asset-protocol URLs need no cleanup, so this is a no-op.
 */
export function releaseMediaUrl(url: string | null | undefined): void {
  if (url) contentBlobs.release(url);
}
