/**
 * The icon that stands for a file in a message or in the composer: a folder,
 * or the kind of thing its extension says it is. Names are Material Symbols.
 */
import { fileExtension } from "$lib/utils/file-utils";

const ICON_BY_EXTENSION: Readonly<Record<string, string>> = {
  ...group("picture_as_pdf", ["pdf"]),
  ...group("folder_zip", ["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "tgz"]),
  ...group("image", ["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "avif", "heic", "tiff"]),
  ...group("movie", ["mp4", "m4v", "mov", "mkv", "webm", "avi", "ogv"]),
  ...group("audio_file", ["mp3", "wav", "flac", "m4a", "ogg", "opus", "aac", "weba"]),
  ...group("description", ["doc", "docx", "odt", "rtf", "txt", "md", "pages"]),
  ...group("table_chart", ["xls", "xlsx", "ods", "csv", "numbers"]),
  ...group("slideshow", ["ppt", "pptx", "odp", "key"]),
  ...group("code", [
    "ts",
    "tsx",
    "js",
    "jsx",
    "json",
    "html",
    "css",
    "svelte",
    "rs",
    "py",
    "go",
    "java",
    "kt",
    "c",
    "cpp",
    "h",
    "sh",
    "ps1",
    "toml",
    "yaml",
    "yml",
    "xml",
    "sql",
  ]),
  ...group("terminal", ["exe", "msi", "apk", "dmg", "deb", "appimage", "bat"]),
};

function group(icon: string, extensions: readonly string[]): Record<string, string> {
  return Object.fromEntries(extensions.map((extension) => [extension, icon]));
}

export function fileIcon(name: string, isFolder = false): string {
  if (isFolder) return "folder";
  return ICON_BY_EXTENSION[fileExtension(name).replace(/^\./, "")] ?? "draft";
}

/** "2.4 MB · PDF" for a file, "48 items · 312.5 MB" for a folder. */
export function fileSummary(
  name: string,
  size: string | undefined,
  folder?: { fileCount?: number },
): string {
  const parts = folder
    ? [
        folder.fileCount
          ? `${folder.fileCount} item${folder.fileCount === 1 ? "" : "s"}`
          : "Folder",
        size,
      ]
    : [size, fileExtension(name).replace(/^\./, "").toUpperCase() || "File"];
  return parts.filter(Boolean).join(" · ");
}
