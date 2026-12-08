/** The system clipboard: text and images out, copied files and pasted image bytes in. */
import { invokeCommand } from "./bridge";
import { writeImage, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { getMediaUrl, releaseMediaUrl } from "./media";

export async function copyToClipboard(text: string): Promise<void> {
  await writeText(text);
}

/** Put an image file on the system clipboard as a bitmap. */
export async function copyImageToClipboard(path: string): Promise<void> {
  const url = await getMediaUrl(path, { kind: "image" });
  if (!url) throw new Error("Image is not available");
  try {
    // The clipboard plugin decodes PNG only; let the webview decode JPEG/WebP/GIF.
    const bitmap = await createImageBitmap(await (await fetch(url)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Image could not be converted");
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const png = await canvas.convertToBlob({ type: "image/png" });
    await writeImage(new Uint8Array(await png.arrayBuffer()));
  } finally {
    releaseMediaUrl(url);
  }
}

/** Paths of the files copied in the system file manager; empty when the clipboard holds none. */
export async function getClipboardFiles(): Promise<string[]> {
  return invokeCommand<string[]>("get_clipboard_files");
}

/** Save pasted image bytes to a private cache file and return its path. */
export async function saveClipboardImage(data: Blob | Uint8Array, mime: string): Promise<string> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer());
  return invokeCommand<string>("save_clipboard_image", bytes, { headers: { "x-mime": mime } });
}
