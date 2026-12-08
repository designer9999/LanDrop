/**
 * What a paste into the composer attaches. The clipboard can hold copied files
 * (as paths), raw image bytes (a screenshot, "Copy image"), or both at once for
 * the same files; this decides which of them become attachments.
 */
import { errorText } from "$lib/utils/errors";

/**
 * Clipboard image types `save_clipboard_image` stores under a matching
 * extension. It names everything else `.png`, video included, so other bytes
 * are not passed to it.
 */
const PASTE_BYTE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/bmp",
]);

export interface PastePlan<T> {
  /** Copied files to attach by path, each under its own name. */
  paths: string[];
  /** Clipboard images that exist only as bytes (screenshots, "Copy image"). */
  blobs: T[];
  /** Byte items that cannot be stored and have no file behind them. */
  rejected: number;
}

/**
 * Decide what a paste attaches. When the clipboard lists copied files, that
 * list is the whole paste: it names every file, media or not, and the byte
 * items beside it are the webview's own copies of those same files. Without
 * a file list, storable image bytes are saved and the rest is rejected.
 */
export function planPaste<T extends { type: string }>(
  byteItems: readonly T[],
  copiedPaths: readonly string[],
): PastePlan<T> {
  if (copiedPaths.length > 0) return { paths: [...copiedPaths], blobs: [], rejected: 0 };
  const blobs = byteItems.filter((item) => PASTE_BYTE_TYPES.has(item.type.toLowerCase()));
  return { paths: [], blobs, rejected: byteItems.length - blobs.length };
}

/**
 * The image and video bytes on the clipboard: screenshots, "Copy image" in
 * browsers, phone keyboards — and the webview's own copies of files copied in
 * Explorer or Finder.
 */
export function clipboardMedia(data: DataTransfer): File[] {
  return [...data.items]
    .filter((item) => item.kind === "file" && /^(image|video)\//.test(item.type))
    .map((item) => item.getAsFile())
    .filter((file): file is File => !!file);
}

/** Where a paste gets its file list from and where its attachments go. */
export interface PasteTarget<T> {
  /** Paths of the files copied in the system file manager (none on mobile). */
  copiedPaths: () => Promise<string[]>;
  attachPaths: (paths: string[]) => Promise<void>;
  /** Store one clipboard image and attach the stored file. */
  attachBytes: (item: T) => Promise<void>;
  notify: (message: string) => void;
}

/** Attach what was pasted; anything that cannot be attached is reported, not dropped silently. */
export async function attachPaste<T extends { type: string }>(
  byteItems: readonly T[],
  target: PasteTarget<T>,
): Promise<void> {
  const plan = planPaste(byteItems, await target.copiedPaths());
  if (plan.paths.length > 0) await target.attachPaths(plan.paths);
  for (const item of plan.blobs) {
    try {
      await target.attachBytes(item);
    } catch (error) {
      target.notify(`Couldn't paste: ${errorText(error)}`);
    }
  }
  if (plan.rejected > 0) target.notify("That can't be pasted here — attach the file instead");
}
