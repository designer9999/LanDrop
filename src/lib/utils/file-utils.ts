/**
 * Media the webview may display or play, by file extension. These mirror the
 * backend lists (src-tauri/src/media/scope.rs: MEDIA_IMAGE_EXTS,
 * MEDIA_VIDEO_EXTS, MEDIA_AUDIO_EXTS; media/thumbnails.rs: THUMBNAIL_EXTS)
 * and a test that reads those files keeps them identical: the backend refuses
 * every other extension for the asset scope and for thumbnails, so a type
 * listed only here renders as a broken tile.
 */
export const IMAGE_EXTS = new Set([
  ".jpg",
  ".jpeg",
  ".jpe",
  ".jfif",
  ".png",
  ".apng",
  ".gif",
  ".webp",
  ".bmp",
  ".ico",
  ".avif",
]);
export const VIDEO_EXTS = new Set([".mp4", ".m4v", ".webm", ".mov", ".ogv", ".mkv"]);
/** Audio, played inline. Voice notes are .m4a, .weba (never .webm: that is video) or .ogg. */
export const AUDIO_EXTS = new Set([
  ".m4a",
  ".weba",
  ".ogg",
  ".opus",
  ".mp3",
  ".wav",
  ".aac",
  ".flac",
]);
/** Images the backend can decode into a cached thumbnail; the rest show at full size. */
export const THUMBNAIL_EXTS = new Set([
  ".jpg",
  ".jpeg",
  ".jpe",
  ".jfif",
  ".png",
  ".gif",
  ".webp",
  ".bmp",
  ".ico",
]);

export function fileNameFromPath(path: string, fallback = ""): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? fallback;
}

export function fileExtension(nameOrExt: string): string {
  const name = fileNameFromPath(nameOrExt, nameOrExt).trim().toLowerCase();
  if (!name) return "";
  if (name.startsWith(".") && !name.slice(1).includes(".")) return name;
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return "";
  return name.slice(dot);
}

export function fileExtensionLabel(nameOrExt: string, fallback = "FILE"): string {
  return fileExtension(nameOrExt).replace(/^\./, "").toUpperCase() || fallback;
}

export function isImage(nameOrExt: string): boolean {
  return IMAGE_EXTS.has(fileExtension(nameOrExt));
}

export function isVideo(nameOrExt: string): boolean {
  return VIDEO_EXTS.has(fileExtension(nameOrExt));
}

export function isAudio(nameOrExt: string): boolean {
  return AUDIO_EXTS.has(fileExtension(nameOrExt));
}

export function canThumbnail(nameOrExt: string): boolean {
  return THUMBNAIL_EXTS.has(fileExtension(nameOrExt));
}

const MEDIA_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".jpe": "image/jpeg",
  ".jfif": "image/jpeg",
  ".png": "image/png",
  ".apng": "image/apng",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
  ".mp4": "video/mp4",
  ".m4v": "video/x-m4v",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg",
  ".mkv": "video/x-matroska",
  ".m4a": "audio/mp4",
  ".weba": "audio/webm",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
};

const FALLBACK_MIME = { image: "image/jpeg", video: "video/mp4", audio: "audio/mp4" } as const;

/**
 * MIME type for a displayable image, video or audio file. `kind` decides the
 * fallback for a name without a known extension (Android content:// names
 * often have none).
 */
export function mediaMimeFromName(
  nameOrExt: string,
  kind: "image" | "video" | "audio" = "image",
): string {
  return MEDIA_MIME[fileExtension(nameOrExt)] ?? FALLBACK_MIME[kind];
}

/**
 * Walk up from a received file's absolute path to the on-disk folder that
 * corresponds to the transfer's top-level folder attachment
 * (`relativeName` counts the nesting depth).
 */
export function getReceivedFolderPath(filePath: string, relativeName: string): string {
  let folderPath = filePath;
  const segmentCount = relativeName.split("/").filter(Boolean).length;
  for (let i = 1; i < segmentCount; i += 1) {
    folderPath = folderPath.replace(/[\\/][^\\/]+$/, "");
  }
  return folderPath;
}

/** Join a base folder and a relative name using the base's separator style. */
export function joinReceivePath(baseFolder: string, name: string): string {
  const trimmedBase = baseFolder.replace(/[\\/]+$/, "");
  if (!trimmedBase) return name;
  const separator = trimmedBase.includes("\\") ? "\\" : "/";
  const normalizedName = name.replace(/^[/\\]+/, "").replace(/[\\/]+/g, separator);
  return `${trimmedBase}${separator}${normalizedName}`;
}

export function limitHistoryItems<T>(items: T[], maxItems: number): T[] {
  return items.length > maxItems ? items.slice(0, maxItems) : items;
}

export function fileSizeStr(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}
