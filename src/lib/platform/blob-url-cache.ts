/**
 * Byte-budgeted, reference-counted LRU for media object URLs.
 *
 * Media on disk streams through the asset protocol and never comes here. Only
 * Android content:// URIs do: the asset protocol cannot read them, so each one
 * is copied whole into a Blob, and this budget is what bounds that memory.
 * Every tile or viewer showing a URL holds one reference per acquire() or
 * insert(); release() drops it. Entries with no references are evicted
 * least-recently-used once the byte budget is exceeded — only then is the
 * injected revoke callback invoked.
 *
 * Pure data structure (revocation is injected) so it is unit-testable.
 */

interface BlobCacheEntry {
  url: string;
  bytes: number;
  refs: number;
}

export class BlobUrlCache {
  /** path -> entry; Map insertion order doubles as the LRU order. */
  private entries = new Map<string, BlobCacheEntry>();
  private urlToPath = new Map<string, string>();
  private totalBytes = 0;

  constructor(
    private readonly budgetBytes: number,
    private readonly revoke: (url: string) => void,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  refCount(path: string): number {
    return this.entries.get(path)?.refs ?? 0;
  }

  /** Look up an entry, take a reference, and mark it most-recently-used. */
  acquire(path: string): string | null {
    const entry = this.entries.get(path);
    if (!entry) return null;
    this.entries.delete(path);
    this.entries.set(path, entry);
    entry.refs += 1;
    return entry.url;
  }

  /**
   * Insert a freshly created URL with one reference held by the caller.
   * If the path was somehow loaded twice, the previous URL is revoked.
   */
  insert(path: string, url: string, bytes: number): void {
    const existing = this.entries.get(path);
    if (existing) {
      this.entries.delete(path);
      this.urlToPath.delete(existing.url);
      this.totalBytes -= existing.bytes;
      this.revoke(existing.url);
    }
    this.entries.set(path, { url, bytes, refs: 1 });
    this.urlToPath.set(url, path);
    this.totalBytes += bytes;
    this.evictOverBudget();
  }

  /**
   * Drop one reference by URL. Returns false for URLs this cache does not
   * own (caller should handle those itself). Unreferenced entries stay
   * cached for reuse until the byte budget forces eviction.
   */
  release(url: string): boolean {
    const path = this.urlToPath.get(url);
    if (path === undefined) return false;
    const entry = this.entries.get(path);
    if (!entry) return false;
    entry.refs = Math.max(0, entry.refs - 1);
    this.evictOverBudget();
    return true;
  }

  private evictOverBudget(): void {
    if (this.totalBytes <= this.budgetBytes) return;
    for (const [path, entry] of this.entries) {
      if (this.totalBytes <= this.budgetBytes) break;
      if (entry.refs > 0) continue;
      this.entries.delete(path);
      this.urlToPath.delete(entry.url);
      this.totalBytes -= entry.bytes;
      this.revoke(entry.url);
    }
  }
}

/**
 * 128 MiB of released Blobs are kept for reuse (a few dozen full-size photos).
 * A Blob that is still on screen is never revoked, whatever its size.
 */
export const BLOB_CACHE_BUDGET_BYTES = 128 * 1024 * 1024;
